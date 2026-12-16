'use strict';
// De instellingenpagina mag nooit een heel token in de HTML zetten: van dat
// scherm staan schermafdrukken in docs/ en die gaan mee naar GitHub. Deze test
// bouwt de pagina zoals de browser dat doet (met een nagebootste API) en kijkt
// of het echte token er niet in staat — en of 'Toon' het wél tevoorschijn haalt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const regel = (naam) => script.match(new RegExp('^const ' + naam + ' = .*$', 'm'))[0];

// laadInstellingen uit de pagina knippen, tot de sluitende accolade op kolom 0.
const begin = script.indexOf('async function laadInstellingen()');
assert.ok(begin > 0, 'laadInstellingen niet gevonden in public/index.html');
const regels = script.slice(begin).split('\n');
const eind = regels.findIndex((r, i) => i > 0 && r.startsWith('}'));
assert.ok(eind > 20, 'einde van laadInstellingen niet gevonden');
const functie = regels.slice(0, eind + 1).join('\n');

// Een nagemaakt token: dit bestand gaat mee naar de openbare repo, dus er mag
// nooit een echt token in staan.
const AGENT = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';

const BEL = { aan: true, standaard: 'kritiek', niveaus: ['nooit', 'kritiek', 'waarschuwing', 'alles'],
  labels: { nooit: 'Nooit bellen', kritiek: 'Alleen als iets neer is (kritiek)', waarschuwing: 'Kritiek en waarschuwingen', alles: 'Alles, ook herstelmeldingen' },
  soorten: ['host neer', 'poort open'], stil_nu: true, stil_van: '23:30', stil_tot: '07:00',
  url: 'http://192.168.1.213:8099', regels: [{ doel: '*', niveau: 'kritiek', soorten: [] }],
  doelen: [{ doel: '*', naam: 'Alles (standaard)', soort: 'alles' }], laatst: '', laatst_fout: '', gebeld: 0 };

// De hele pagina-opbouw draaien zonder browser: alleen de functies die
// laadInstellingen aanroept worden nagebootst.
function bouwPagina(instellingen, clipboard) {
  const elementen = new Map();
  const element = (sel) => {
    if (!elementen.has(sel)) {
      elementen.set(sel, { sel, value: '', textContent: '', innerHTML: '', dataset: {}, style: {},
        listeners: {}, addEventListener(soort, fn) { (this.listeners[soort] ||= []).push(fn); },
        querySelectorAll: () => [], classList: { add() {}, remove() {} } });
    }
    return elementen.get(sel);
  };
  const beeld = { innerHTML: '', dataset: {}, querySelectorAll: () => [], addEventListener() {} };
  const bron = 'let belInfo = null;\n'
    + 'const laadBelInfo = async () => { belInfo = ' + JSON.stringify(BEL) + '; };\n'
    + regel('esc') + '\n' + regel('afgekapt') + '\n' + functie + '\n'
    + 'return { laadInstellingen, afgekapt };';
  const fn = new Function('$', 'api', 'beeld', 'toast', 'geleden', 'chip', 'belInstellingenKaart',
    'document', 'navigator', 'confirm', 'setTimeout', bron);
  const gemaakt = fn((sel) => element(sel), async () => instellingen, beeld, () => {}, () => 'net',
    (t) => '<span>' + t + '</span>', () => '', { querySelectorAll: () => [] },
    { clipboard: { writeText: async (t) => clipboard.push(t) } }, () => true, (f) => { f(); return 0; });
  return { fn: gemaakt, element, beeld };
}

const instellingen = {
  versie: '1.16.0', agent_token: AGENT, github_token: 'ingesteld', github_gebruiker: 'Theberas04',
  slack_aan: true, slack_webhook: 'https://hooks.slack.com/services/T000/B000/xyz',
  publiek_adres: 'https://dashboard.werdensmedia.net', meld_adres: 'https://melden.werdensmedia.net',
  mail_aan: false, mail_host: '', mail_poort: 587, mail_gebruiker: '', mail_van: '', mail_van_naam: '',
  mail_wachtwoord_ingesteld: false, mail_beveiliging: 'starttls', projecten_op: null,
  jarvis_aan: true, jarvis_standaard: 'kritiek', jarvis_url: 'http://192.168.1.213:8099',
  jarvis_stil_van: '23:30', jarvis_stil_tot: '07:00', jarvis_laatst: '', jarvis_laatst_fout: '',
  bel_niveaus: BEL.niveaus, bel_labels: BEL.labels,
};

test('de instellingenpagina toont het agent-token afgekapt, niet heel', async () => {
  const p = bouwPagina(instellingen, []);
  await p.fn.laadInstellingen();
  const pagina = p.beeld.innerHTML;
  assert.ok(pagina.includes('ICT-agent koppelen'), 'de pagina is niet opgebouwd');
  assert.equal(pagina.includes(AGENT), false, 'het hele agent-token staat in de HTML');
  assert.ok(pagina.includes(p.fn.afgekapt(AGENT)), 'de afgekapte vorm staat er niet in');
});

test('het GitHub-token en het curl-voorbeeld staan ook afgekapt', async () => {
  const p = bouwPagina(instellingen, []);
  await p.fn.laadInstellingen();
  const pagina = p.beeld.innerHTML;
  // De server stuurt het GitHub-token nooit mee, alleen 'ingesteld'; dat mag
  // gewoon leesbaar blijven staan.
  assert.ok(pagina.includes('ingesteld'));
  assert.ok(!/[0-9a-f]{40}/.test(pagina), 'er staat een lang token in de HTML');
  // In de HTML staan de aanhalingstekens als &quot;.
  const voorbeeld = pagina.match(/curl -H &quot;Authorization: Bearer ([^&]+)&quot;/)[1];
  assert.equal(voorbeeld, p.fn.afgekapt(AGENT));
});

test('Toon haalt het hele token tevoorschijn en Verberg doet het weer weg', async () => {
  const p = bouwPagina(instellingen, []);
  await p.fn.laadInstellingen();
  const veld = p.element('#token');
  // Zoals de browser: het invoerveld heeft de waarde uit de opgebouwde HTML.
  veld.value = p.beeld.innerHTML.match(/id="token" value="([^"]*)"/)[1].replace(/&quot;/g, '"');
  const knop = p.element('#toon-token');
  assert.equal(veld.value, p.fn.afgekapt(AGENT));
  knop.listeners.click[0]();
  assert.equal(veld.value, AGENT, 'Toon laat het token niet zien');
  assert.equal(knop.textContent, 'Verberg');
  knop.listeners.click[0]();
  assert.equal(veld.value, p.fn.afgekapt(AGENT));
  assert.equal(knop.textContent, 'Toon');
});

test('Kopiëren gebruikt het hele token, ook als het afgekapt in beeld staat', async () => {
  const gekopieerd = [];
  const p = bouwPagina(instellingen, gekopieerd);
  await p.fn.laadInstellingen();
  await p.element('#kopieer').listeners.click[0]();
  assert.deepEqual(gekopieerd, [AGENT], 'er is iets anders dan het hele token gekopieerd');
});
