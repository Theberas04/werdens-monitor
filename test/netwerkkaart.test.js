'use strict';
// Tests voor de netwerkkaart: het eigen lib-bestand dat de topologie opbouwt, de
// API-route die hem aan de UI geeft, en de afspraak dat de kaartcode geen enkele
// externe bron gebruikt. Geen regel uit scanopy; alleen het idee is vergelijkbaar.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-kaart-'));
process.env.DB_PATH = path.join(TMP, 'monitor.db');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.GITHUB_TOKEN = '';
process.env.PORT = '0';

const kaart = require('../lib/netwerkkaart');
const { server, db } = require('../server');

const INDEX = path.join(__dirname, '..', 'public', 'index.html');

const HOSTS = [
  { ip: '192.168.1.10', naam: 'Proxmox', hostnaam: 'pve.local', ok: true, poorten: [22, 8006], laatste_scan: '2026-12-31T10:00:00Z' },
  { ip: '192.168.1.41', naam: 'TrueNAS', ok: false, poorten: [80, 443], laatste_scan: '2026-12-31T09:30:00Z' },
];
const APPARATEN = [
  { id: 3, naam: 'UniFi-controller', url: 'https://192.168.1.1', status: 'ok', laatste: '2026-12-31T10:05:00Z' },
];

test('knooppunten: de gateway staat in het midden en elke host wordt een knoop', () => {
  const k = kaart.maakKaart({ hosts: HOSTS, apparaten: APPARATEN, gateway: '192.168.1.1', subnet: '192.168.1.0/24' });
  assert.equal(k.subnet, '192.168.1.0/24');
  assert.equal(k.knooppunten[0].id, 'gateway', 'de gateway staat vooraan');
  assert.equal(k.knooppunten[0].soort, 'gateway');
  assert.equal(k.knooppunten[0].x, Math.round(k.breedte / 2), 'de gateway staat in het midden');
  // Elke host en elk apparaat krijgt precies één knooppunt met zijn adres erop.
  const ips = k.knooppunten.filter((n) => n.soort !== 'gateway').map((n) => n.ip).sort();
  assert.deepEqual(ips, ['192.168.1.1', '192.168.1.10', '192.168.1.41'], 'hosts en apparaten staan erop');
  assert.equal(k.tel.hosts, 2);
  assert.equal(k.tel.apparaten, 1);
  const proxmox = k.knooppunten.find((n) => n.ip === '192.168.1.10');
  assert.equal(proxmox.naam, 'Proxmox');
  assert.deepEqual(proxmox.poorten, [22, 8006], 'de al bekende open poorten gaan mee');
});

test('verbindingen: vanaf de gateway naar elk knooppunt, nooit naar zichzelf', () => {
  const k = kaart.maakKaart({ hosts: HOSTS, apparaten: APPARATEN });
  const randen = k.knooppunten.filter((n) => n.soort !== 'gateway');
  assert.equal(k.verbindingen.length, randen.length, 'elk knooppunt heeft één verbinding');
  for (const v of k.verbindingen) {
    assert.equal(v.van, 'gateway', 'de verbinding begint bij de gateway');
    assert.notEqual(v.naar, 'gateway', 'geen verbinding naar de gateway zelf');
    assert.ok(randen.some((n) => n.id === v.naar), 'de verbinding wijst naar een bestaand knooppunt');
  }
  const ids = k.verbindingen.map((v) => v.naar).sort();
  assert.equal(new Set(ids).size, ids.length, 'geen dubbele verbindingen');
});

test('status: online blijft groen, offline wordt rood en de lijn volgt de knoop', () => {
  const k = kaart.maakKaart({ hosts: HOSTS, apparaten: APPARATEN });
  const online = k.knooppunten.find((n) => n.ip === '192.168.1.10');
  const offline = k.knooppunten.find((n) => n.ip === '192.168.1.41');
  assert.equal(online.status, 'ok');
  assert.equal(offline.status, 'neer', 'een host die niet antwoordt is offline');
  const lijnOffline = k.verbindingen.find((v) => v.naar === offline.id);
  const lijnOnline = k.verbindingen.find((v) => v.naar === online.id);
  assert.equal(lijnOffline.status, 'neer', 'de lijn naar een offline knoop is offline');
  assert.equal(lijnOnline.status, 'ok');
  // Apparaten: alleen 'ok' is online, een stilstaand apparaat is het niet.
  assert.equal(kaart.apparaatStatus({ status: 'fout' }), 'neer');
  assert.equal(kaart.apparaatStatus({ status: 'stil' }), 'neer');
  assert.equal(kaart.apparaatStatus({ status: 'ok' }), 'ok');
});

test('lege lijst: alleen de gateway, geen verbindingen, geen crash', () => {
  const k = kaart.maakKaart({ hosts: [], apparaten: [] });
  assert.equal(k.knooppunten.length, 1, 'zonder hosts blijft alleen de gateway over');
  assert.equal(k.knooppunten[0].soort, 'gateway');
  assert.equal(k.verbindingen.length, 0, 'niets te verbinden');
  assert.equal(k.tel.hosts, 0);
  assert.equal(k.tel.apparaten, 0);
});

test('layoutfunctie: knooppunten krijgen getallen en liggen rond het midden', () => {
  const randen = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  kaart.plaatsRond(randen, 900, 620);
  for (const r of randen) {
    assert.equal(typeof r.x, 'number');
    assert.equal(typeof r.y, 'number');
    assert.notEqual(r.x + ',' + r.y, '0,0', 'een positie is berekend');
  }
  const posities = new Set(randen.map((r) => r.x + ',' + r.y));
  assert.equal(posities.size, 4, 'elk knooppunt heeft zijn eigen plek');
  // Eén knooppunt mag niet bovenop de gateway (het midden) liggen.
  const een = [{ id: 'x' }];
  kaart.plaatsRond(een, 900, 620);
  assert.notEqual(een[0].y, 310, 'een enkel knooppunt ligt niet op de gateway');
});

test('de kaartcode in de pagina gebruikt geen enkele externe bron', () => {
  const html = fs.readFileSync(INDEX, 'utf8');
  const blok = html.match(/\/\/ ── netwerkkaart[\s\S]*?\/\/ ── eigen software/);
  assert.ok(blok, 'de netwerkkaart-sectie staat in public/index.html');
  const code = blok[0];
  assert.ok(code.length > 400, 'de sectie bevat echte code');
  // Geen CDN, geen externe bibliotheek, geen verwijzing naar buiten.
  assert.doesNotMatch(code, /https?:\/\//i, 'geen enkele http(s)-URL in de kaartcode');
  assert.doesNotMatch(code, /\/\/[a-z0-9.-]+\.[a-z]{2,}\//i, 'geen protocol-loze externe URL');
  assert.doesNotMatch(code, /<script[\s>]/i, 'geen script-tag');
  assert.doesNotMatch(code, /\bimport\b|\brequire\(/, 'geen externe module');
  assert.doesNotMatch(code, /cdnjs|unpkg|jsdelivr|googleapis|bootstrapcdn|cloudflare|code\.jquery/i, 'geen CDN-bron of externe bibliotheek');
  // En de kern van het eigen werk staat er wel.
  assert.match(code, /netwerkkaartSvg|data-knoop/, 'de eigen SVG-tekencode staat er');
});

test('API: /api/netwerkkaart geeft de bekende hosts en apparaten als topologie', async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const basis = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(basis + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wachtwoord: 'testwachtwoord123' }),
  });
  assert.equal(login.status, 200);
  const koek = login.headers.get('set-cookie').split(';')[0];

  db.prepare('INSERT INTO hosts(ip,naam,notitie,interval_s,actief,aangemaakt,laatste_scan,ok,poorten) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('192.168.1.55', 'Kastje', '', 300, 1, '2026-12-31T10:00:00Z', '2026-12-31T10:00:00Z', 1, JSON.stringify([22, 80]));

  const r = await fetch(basis + '/api/netwerkkaart', { headers: { cookie: koek } });
  assert.equal(r.status, 200);
  const { kaart: k } = await r.json();
  assert.ok(k && Array.isArray(k.knooppunten), 'er komt een kaart terug');
  assert.equal(k.knooppunten[0].soort, 'gateway');
  const kast = k.knooppunten.find((n) => n.ip === '192.168.1.55');
  assert.ok(kast, 'de toegevoegde host staat op de kaart');
  assert.equal(kast.naam, 'Kastje');
  assert.equal(kast.status, 'ok');
  assert.deepEqual(kast.poorten, [22, 80]);
  assert.ok(k.verbindingen.some((v) => v.naar === kast.id), 'de host hangt aan de gateway');
  assert.ok(Array.isArray(k.legenda) && k.legenda.length >= 3, 'de legenda gaat mee');

  server.close();
  db.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});
