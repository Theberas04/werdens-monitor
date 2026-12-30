'use strict';
// De iconen op de projectkaarten: elk bestand waar de code naar kan verwijzen
// moet echt in public/assets/icons staan, en de herkomst moet vastliggen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ICONEN_MAP = path.join(__dirname, '..', 'public', 'assets', 'icons');
const INDEX = path.join(__dirname, '..', 'public', 'index.html');

const html = () => fs.readFileSync(INDEX, 'utf8');
const bestanden = () => fs.readdirSync(ICONEN_MAP).filter((f) => f.endsWith('.svg'));

// De ICONEN-map uit de pagina lezen: taal → bestandsnaam.
function iconenMap() {
  const blok = html().match(/const ICONEN = \{([\s\S]*?)\};/);
  assert.ok(blok, 'de ICONEN-map staat in public/index.html');
  const map = {};
  for (const m of blok[1].matchAll(/'?([A-Za-z#+ ]+)'?\s*:\s*'([a-z0-9-]+)'/g)) map[m[1].trim()] = m[2];
  return map;
}

test('elke taal in de ICONEN-map heeft een icoon in de map', () => {
  const map = iconenMap();
  assert.ok(Object.keys(map).length >= 10, 'er zijn meerdere talen gekoppeld, nu ' + Object.keys(map).length);
  for (const bestand of Object.values(map)) {
    assert.ok(bestanden().includes(bestand + '.svg'), 'ontbreekt: ' + bestand + '.svg');
  }
  assert.ok(bestanden().includes('github.svg'), 'de terugvaloptie github.svg staat er');
});

test('elk icoon is een echte svg en de licentie ligt ernaast', () => {
  const svg = bestanden();
  assert.ok(svg.length >= 15, 'er staan iconen in de map, nu ' + svg.length);
  for (const f of svg) {
    const inhoud = fs.readFileSync(path.join(ICONEN_MAP, f), 'utf8').trim();
    assert.match(inhoud, /<svg[\s>]/, f + ' is geen svg');
  }
  const licentie = fs.readFileSync(path.join(ICONEN_MAP, 'LICENSE-dashboard-icons.txt'), 'utf8');
  assert.match(licentie, /Apache License/, 'de licentie van dashboard-icons staat erbij');
  const bron = fs.readFileSync(path.join(ICONEN_MAP, 'BRON.md'), 'utf8');
  assert.match(bron, /dashboard-icons/, 'de herkomst is vastgelegd');
});

test('de taal van een repo wijst naar een bestaand icoon, met github als terugval', () => {
  const functie = html().match(/const icoonVan = \(p\) =>(.*);/);
  assert.ok(functie, 'de functie icoonVan staat er');
  const maak = new Function('p', 'ICONEN', 'return ' + functie[1].trim());
  const map = iconenMap();
  const pad = (p) => maak(p, map).replace(/^\/assets\/icons\//, '');
  assert.equal(pad({ taal: 'JavaScript' }), 'javascript.svg');
  assert.equal(pad({ taal: 'Python' }), 'python.svg');
  assert.equal(pad({ taal: 'C#' }), 'csharp.svg');
  assert.equal(pad({ taal: 'Brainfuck' }), 'github.svg', 'onbekende taal valt terug');
  assert.equal(pad({}), 'github.svg', 'geen taal valt terug');
});

test('de projectkaart toont het logo met een terugval als het bestand weg is', () => {
  const t = html();
  assert.match(t, /class="proj-logo" src="' \+ icoonVan\(p\)/, 'de kaart gebruikt icoonVan');
  assert.match(t, /class="rij-logo" src="' \+ icoonVan\(p\)/, 'de overzichtsrij gebruikt icoonVan');
  assert.match(t, /onerror="this\.remove\(\)"/, 'een ontbrekend bestand haalt zichzelf weg');
});
