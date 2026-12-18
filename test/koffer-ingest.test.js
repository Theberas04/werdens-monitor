'use strict';
// Tests voor de ontvangende kant van de flightcase: een koffer stuurt zijn stand naar dit dashboard
// (POST /meld of POST /api/koffer/stand), het dashboard bewaart die stand en toont hem op de tab
// Koffers naast de bronnen die het al ophaalt. Geen echt netwerk voor de bronnen (nagebootst).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');

const k = require('../lib/koffers');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-kofferingest-'));
process.env.DB_PATH = path.join(TMP, 'monitor.db');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.GITHUB_TOKEN = '';
process.env.PORT = '0';
process.env.PUBLIEK_POORT = '0';
process.env.KOFFER_POORT = '0';

const { server, kofferServer, db } = require('../server');

let hoofd;
let kofferBasis;
let koek = '';

const BERICHT = {
  machine: 'SET-02',
  versie: '1.4.2',
  activiteit: 'innemen',
  kaart: 'CFE-01',
  productie: 'Serie 2026-Q1',
  tijd: '2026-03-01T11:59:30Z',
  ontvangen: '2026-03-01T11:59:35Z',
  locatie: { naam: 'Set 2', adres: 'Hilversum', lat: 52.0907, lon: 5.1214 },
  voortgang: { percent: 42, files_done: 3, files_total: 10, mbps: 610 },
  temperatuur: 41,
  schijven: [{ naam: 'SSD-A', vrij_procent: 60, oordeel: 'ruim' }],
  waarschuwingen: [],
  onbekend_veld: 'moet bewaard blijven',
};

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await new Promise((r) => kofferServer.listen(0, '127.0.0.1', r));
  hoofd = 'http://127.0.0.1:' + server.address().port;
  kofferBasis = 'http://127.0.0.1:' + kofferServer.address().port;
  await inloggen();
  await patch({ eigen_locatie: '{"naam":"Studio Hilversum","lat":52.23,"lon":5.17}' });
});

test.after(() => {
  server.close();
  kofferServer.close();
  db.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

async function inloggen() {
  if (koek) return koek;
  const r = await fetch(hoofd + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wachtwoord: 'testwachtwoord123' }),
  });
  koek = String(r.headers.get('set-cookie') || '').split(';')[0];
  return koek;
}

async function patch(lichaam) {
  const r = await fetch(hoofd + '/api/instellingen', {
    method: 'PATCH', headers: { 'content-type': 'application/json', cookie: koek },
    body: JSON.stringify(lichaam),
  });
  return { status: r.status, d: await r.json() };
}

async function koffers() {
  const r = await fetch(hoofd + '/api/koffers', { headers: { cookie: koek } });
  return r.json();
}

function post(url, bericht, sleutel) {
  const headers = { 'content-type': 'application/json' };
  if (sleutel !== undefined) headers['x-koffer-sleutel'] = sleutel;
  return fetch(url, { method: 'POST', headers, body: typeof bericht === 'string' ? bericht : JSON.stringify(bericht) });
}

// ── de pure functies uit lib/koffers ─────────────────────────────────────────

const NU = Date.parse('2026-03-01T12:00:00Z');

test('gepushteRegels: het tijdstip van ontvangst door dit dashboard is de leeftijd', () => {
  const regels = k.gepushteRegels([{ machine: 'SET-02', bericht: JSON.stringify(BERICHT),
    ontvangen: '2026-03-01T11:59:40Z' }], { nuMs: NU });
  assert.equal(regels.length, 1);
  assert.equal(regels[0].gepusht, true);
  assert.equal(regels[0].bron_naam, 'dit dashboard');
  assert.equal(regels[0].leeftijd_seconden, 20, 'het ontvangstmoment van het dashboard telt, niet het uur van de koffer');
  assert.equal(regels[0].locatie_tekst, 'Set 2, Hilversum');
  assert.equal(regels[0].voortgang_tekst, '3/10 bestanden');
});

test('gepushteRegels: onleesbare JSON wordt geen crash maar een lege stand met behoud van de machine', () => {
  const regels = k.gepushteRegels([{ machine: 'SET-09', bericht: 'geen json', ontvangen: '2026-03-01T11:59:40Z' }], { nuMs: NU });
  assert.equal(regels[0].naam, 'SET-09');
  assert.equal(regels[0].leeftijd_seconden, 20, 'het ontvangstmoment blijft de leeftijd bepalen');
  assert.equal(regels[0].verouderd, false);
});

test('voegSamen: één regel per machine, geen dubbele regels', () => {
  const opgehaald = [k.regelVan({ machine: 'SET-02', tijd: '2026-03-01T11:59:50Z' }, { nuMs: NU, bronNaam: 'studio' })];
  const gepusht = k.gepushteRegels([{ machine: 'SET-02', bericht: JSON.stringify(BERICHT), ontvangen: '2026-03-01T11:59:00Z' }], { nuMs: NU });
  const uit = k.voegSamen(opgehaald, gepusht);
  assert.equal(uit.length, 1, 'dezelfde machine levert één regel op');
  assert.equal(uit[0].bron_naam, 'studio', 'de versste bron (10 seconden) wint');
  assert.equal(uit[0].andere_bron, 'dit dashboard', 'de andere weg wordt genoemd');
});

test('voegSamen: bij een verse push wint de push en heet de andere bron bij naam', () => {
  const opgehaald = [k.regelVan({ machine: 'SET-02', tijd: '2026-03-01T11:00:00Z' }, { nuMs: NU, bronNaam: 'meldpunt' })];
  const gepusht = k.gepushteRegels([{ machine: 'SET-02', bericht: JSON.stringify(BERICHT), ontvangen: '2026-03-01T11:59:50Z' }], { nuMs: NU });
  const uit = k.voegSamen(opgehaald, gepusht);
  assert.equal(uit.length, 1);
  assert.equal(uit[0].gepusht, true);
  assert.equal(uit[0].bron_naam, 'dit dashboard');
  assert.equal(uit[0].andere_bron, 'meldpunt');
});

// ── het bewaarde bericht ─────────────────────────────────────────────────────

test('POST /api/koffer/stand accepteert een stand zonder sleutel en bewaart hem', async () => {
  const r = await post(hoofd + '/api/koffer/stand', BERICHT);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.ok, true);
  assert.equal(d.machine, 'SET-02');
  assert.match(d.ontvangen, /^\d{4}-\d{2}-\d{2}T/, 'het antwoord noemt een iso-tijdstip');
  const rij = db.prepare('SELECT bericht, ontvangen FROM koffer_standen WHERE machine=?').get('SET-02');
  assert.ok(rij, 'de stand staat in de tabel');
  const bewaard = JSON.parse(rij.bericht);
  assert.equal(bewaard.onbekend_veld, 'moet bewaard blijven', 'onbekende velden worden niet weggegooid');
  assert.equal(bewaard.kaart, 'CFE-01');
});

test('POST /meld werkt ook op de dashboard-poort', async () => {
  const r = await post(hoofd + '/meld', { machine: 'SET-05', tijd: '2026-03-01T11:59:00Z' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).machine, 'SET-05');
});

test('een onleesbaar lichaam geeft 400 met een Nederlandse reden', async () => {
  const r = await post(hoofd + '/api/koffer/stand', 'dit is geen json');
  assert.equal(r.status, 400);
  assert.match((await r.json()).fout, /niet leesbaar|JSON/i);
});

test('een bericht zonder machine-naam geeft 400', async () => {
  const r = await post(hoofd + '/api/koffer/stand', { activiteit: 'innemen' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).fout, /machine/i);
});

// ── de sleutel ───────────────────────────────────────────────────────────────

test('met een ingestelde sleutel: ontbrekend of fout 401, juist 200', async () => {
  const { status, d } = await patch({ koffer_sleutel: 'nieuw' });
  assert.equal(status, 200);
  const sleutel = d.koffer_sleutel || (await (await fetch(hoofd + '/api/instellingen', { headers: { cookie: koek } })).json()).koffer_sleutel;
  assert.ok(sleutel && sleutel.length > 10, 'er is een sleutel aangemaakt');

  const zonder = await post(hoofd + '/api/koffer/stand', { machine: 'SET-08' });
  assert.equal(zonder.status, 401);
  assert.match((await zonder.json()).fout, /sleutel/i);

  const fout = await post(hoofd + '/api/koffer/stand', { machine: 'SET-08' }, 'verkeerd');
  assert.equal(fout.status, 401);

  const juist = await post(hoofd + '/api/koffer/stand', { machine: 'SET-08' }, sleutel);
  assert.equal(juist.status, 200);

  // sleutel weer wissen: zonder sleutel accepteren we weer (alleen binnen het eigen netwerk)
  await patch({ koffer_sleutel: '' });
  const weer = await post(hoofd + '/api/koffer/stand', { machine: 'SET-08' });
  assert.equal(weer.status, 200);
});

// ── de samengevoegde lijst ───────────────────────────────────────────────────

test('GET /api/koffers toont de gepushte stand met de eigen bron-aanduiding', async () => {
  const d = await koffers();
  const koffer = (d.koffers || []).find((x) => x.naam === 'SET-02');
  assert.ok(koffer, 'de gepushte koffer staat in de lijst');
  assert.equal(koffer.bron_naam, 'dit dashboard');
  assert.equal(koffer.gepusht, true);
  assert.equal(koffer.locatie_tekst, 'Set 2, Hilversum');
  assert.equal(koffer.afstand_km === null, false, 'met eigen locatie volgt een afstand');
});

test('een koffer die zowel pusht als via een bron komt, staat één keer en de versste wint', async () => {
  // Nagebootste bron: meldt SET-02 met een oude tijd, zodat de verse push wint.
  const nep = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ machine: 'SET-02', activiteit: 'rust', tijd: '2020-01-01T00:00:00Z' }));
  });
  await new Promise((r) => nep.listen(0, '127.0.0.1', r));
  try {
    const adres = '127.0.0.1:' + nep.address().port;
    await patch({ koffers_bronnen: 'studio=' + adres });
    // verse push
    await post(hoofd + '/api/koffer/stand', { ...BERICHT, machine: 'SET-02' });
    const d = await koffers();
    const alle = (d.koffers || []).filter((x) => x.naam === 'SET-02');
    assert.equal(alle.length, 1, 'geen dubbele regel');
    assert.equal(alle[0].gepusht, true, 'de verse push wint van de oude bron');
    assert.equal(alle[0].bron_naam, 'dit dashboard');
    assert.equal(alle[0].andere_bron, 'studio', 'de andere bron wordt genoemd');
    assert.ok((d.bronnen || []).some((b) => b.naam === 'studio'), 'de opgehaalde bron staat er ook in');
  } finally {
    await patch({ koffers_bronnen: '' });
    await new Promise((r) => nep.close(r));
  }
});

// ── de eigen koffer-luisteraar ───────────────────────────────────────────────

test('de koffer-luisteraar heeft een eigen healthz en neemt standen aan', async () => {
  const h = await fetch(kofferBasis + '/healthz');
  assert.equal(h.status, 200);
  assert.equal(await h.text(), 'ok');

  const r = await post(kofferBasis + '/meld', { machine: 'SET-11', locatie: { naam: 'Buiten', lat: 52.1, lon: 5.2 } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).machine, 'SET-11');

  const viaApi = await post(kofferBasis + '/api/koffer/stand', { machine: 'SET-12' });
  assert.equal(viaApi.status, 200);
});

test('de koffer-luisteraar serveert ALLEEN de koffer-routes: /api/overzicht geeft 404', async () => {
  for (const pad of ['/api/overzicht', '/api/koffers', '/api/instellingen', '/', '/index.html']) {
    const r = await fetch(kofferBasis + pad, { headers: { cookie: koek } });
    assert.equal(r.status, 404, pad + ' hoort hier niet te bestaan');
  }
});


// ── het eigen adres van de koffer-poort (koffer_url) ─────────────────────────

test('kofferAdres: leeg laat het afgeleide adres staan', () => {
  assert.equal(k.kofferAdres('', 'http://192.168.1.9:8082/meld'), 'http://192.168.1.9:8082/meld');
  assert.equal(k.kofferAdres(null, 'http://iets/meld'), 'http://iets/meld');
  assert.equal(k.kofferAdres('   ', 'http://iets/meld'), 'http://iets/meld');
});

test('kofferAdres: een kaal domein of host wordt http://<host>/meld, poort alleen als die er staat', () => {
  assert.equal(k.kofferAdres('koffer.werdensmedia.nl', 'x'), 'http://koffer.werdensmedia.nl/meld');
  assert.equal(k.kofferAdres('koffers.studio.local:8082', 'x'), 'http://koffers.studio.local:8082/meld');
});

test('kofferAdres: https blijft https en een eigen pad blijft staan', () => {
  assert.equal(k.kofferAdres('https://koffer.werdensmedia.nl', 'x'), 'https://koffer.werdensmedia.nl/meld');
  assert.equal(k.kofferAdres('https://gateway.example/proxy/meld', 'x'), 'https://gateway.example/proxy/meld');
  assert.equal(k.kofferAdres('https://gateway.example/koffers', 'x'), 'https://gateway.example/koffers');
});

test('kofferAdres: geen dubbele /meld als het pad er al staat', () => {
  assert.equal(k.kofferAdres('http://host/meld', 'x'), 'http://host/meld');
  assert.equal(k.kofferAdres('http://host:8082/meld', 'x'), 'http://host:8082/meld');
  assert.equal(k.kofferAdres('https://host/meld/', 'x'), 'https://host/meld');
});

test('parseKofferUrl: onzin wordt geweigerd met een Nederlandse reden', () => {
  for (const onzin of ['ko ffer', 'koffer@host.nl', '://host', 'ftp://host', 'http://ho st/meld', 'koffer|host']) {
    const uit = k.parseKofferUrl(onzin);
    assert.equal(uit.ok, false, onzin + ' hoort geweigerd te worden');
    assert.match(uit.fout, /adres|schema|hostnaam|tekens/i, onzin + ' krijgt een leesbare reden');
  }
});

test('parseKofferUrl: een leeg adres is toegestaan (valt terug op het afgeleide adres)', () => {
  const uit = k.parseKofferUrl('');
  assert.equal(uit.ok, true);
  assert.equal(uit.leeg, true);
});

// ── het eigen adres via de instellingen ──────────────────────────────────────

test('PATCH /api/instellingen weigert onzin als eigen koffer-adres (400) met een reden', async () => {
  const r = await patch({ koffer_url: 'geen adres met spaties' });
  assert.equal(r.status, 400);
  assert.match(r.d.fout, /spaties|adres|tekens/i);
  // het oude (lege) adres bleef staan
  const d = await (await fetch(hoofd + '/api/instellingen', { headers: { cookie: koek } })).json();
  assert.equal(d.koffer_url, '');
});

test('PATCH /api/instellingen bewaart een geldig eigen adres en toont het effectieve adres', async () => {
  const r = await patch({ koffer_url: 'https://koffer.werdensmedia.nl' });
  assert.equal(r.status, 200);
  const d = await (await fetch(hoofd + '/api/instellingen', { headers: { cookie: koek } })).json();
  assert.equal(d.koffer_url, 'https://koffer.werdensmedia.nl');
  assert.equal(d.koffer_adres_effectief, 'https://koffer.werdensmedia.nl/meld');
  // weer wissen → terug naar het afgeleide adres
  await patch({ koffer_url: '' });
  const d2 = await (await fetch(hoofd + '/api/instellingen', { headers: { cookie: koek } })).json();
  assert.equal(d2.koffer_url, '');
  assert.match(d2.koffer_adres_effectief, /^http:\/\/.+:\d+\/meld$/);
});
