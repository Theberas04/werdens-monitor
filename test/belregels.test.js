'use strict';
// Tests voor Jarvis bellen: de drempel per doel, de uitzonderingen per
// meldingssoort, de stilte-uren, onderhoud, de spreektekst en dat een melding
// Jarvis echt aanroept.
//
// Er wordt niet echt gebeld: er staat een nep-Jarvis op die het verzoek opvangt
// en {"gelukt":true} teruggeeft.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-belregels-'));
process.env.DB_PATH = path.join(TMP, 'monitor.db');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.GITHUB_TOKEN = '';
process.env.PORT = '0';
process.env.PUBLIEK_POORT = '0';
// Korte wachttijden, zodat de tests niet twintig seconden hoeven te wachten.
process.env.JARVIS_GEZONDHEID_MS = '600';
process.env.JARVIS_OPROEP_MS = '700';

const { server, db, bel } = require('../server');

let basis;
let koek = '';
const nepJarvis = { poort: 0, verzoeken: [] };
let nepServer;

function verzoek(pad, opties = {}) {
  const koppen = { ...(opties.koppen || {}) };
  if (koek) koppen.cookie = koek;
  return fetch(basis + pad, {
    method: opties.method || 'GET',
    headers: { 'content-type': 'application/json', ...koppen },
    body: opties.lichaam ? JSON.stringify(opties.lichaam) : undefined,
    redirect: 'manual',
  });
}
async function alsJson(pad, opties) {
  const r = await verzoek(pad, opties);
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, koppen: r.headers };
}

// Een melding rechtstreeks in de database: `meld` is een interne functie en
// meldingen komen normaal uit een scan.
let volgendeIp = 10;
function maakAlert(soort, ernst, ip, bericht) {
  const adres = ip || '192.168.1.' + volgendeIp++;
  const op = new Date().toISOString();
  const r = db.prepare(`INSERT INTO alerts(ip,soort,bericht,op,ernst,gemeld_op,meldingen)
    VALUES(?,?,?,?,?,?,?)`).run(adres, soort, bericht || 'Testmelding ' + soort, op, ernst, op, 1);
  return db.prepare('SELECT * FROM alerts WHERE id=?').get(r.lastInsertRowid);
}

const wacht = (ms) => new Promise((r) => setTimeout(r, ms));
const hhmm = (minutenVanafNu) => {
  const d = new Date(Date.now() + minutenVanafNu * 60000);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
};

test.before(async () => {
  nepServer = http.createServer((vraag, antwoord) => {
    let lijf = '';
    vraag.on('data', (c) => { lijf += c; });
    vraag.on('end', () => {
      // De gezondheidscontrole telt niet mee als oproep.
      if (vraag.url.startsWith('/health')) {
        antwoord.writeHead(200, { 'content-type': 'application/json' });
        return antwoord.end('{"status":"ok","versie":"1.0.0"}');
      }
      nepJarvis.verzoeken.push(JSON.parse(lijf || '{}'));
      antwoord.writeHead(200, { 'content-type': 'application/json' });
      antwoord.end(JSON.stringify({ gelukt: true, melding: 'ok' }));
    });
  });
  await new Promise((r) => nepServer.listen(0, '127.0.0.1', r));
  nepJarvis.poort = nepServer.address().port;

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  basis = 'http://127.0.0.1:' + server.address().port;
  const inlog = await alsJson('/api/login', { method: 'POST', lichaam: { wachtwoord: 'testwachtwoord123' } });
  assert.equal(inlog.status, 200);
  koek = inlog.koppen.get('set-cookie').split(';')[0];

  const r = await alsJson('/api/instellingen', { method: 'PATCH', lichaam: {
    jarvis_aan: true, jarvis_standaard: 'kritiek',
    jarvis_url: 'http://127.0.0.1:' + nepJarvis.poort,
    jarvis_stil_van: '23:30', jarvis_stil_tot: '07:00',
  } });
  assert.equal(r.status, 200);
});

test.after(() => {
  server.close();
  nepServer.close();
  db.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('de standaard staat op kritiek en de niveaus zijn bekend', async () => {
  const r = await alsJson('/api/belregels');
  assert.equal(r.status, 200);
  assert.equal(r.data.standaard, 'kritiek');
  assert.equal(r.data.aan, true);
  assert.deepEqual(r.data.niveaus, ['nooit', 'kritiek', 'waarschuwing', 'alles']);
  assert.ok(r.data.doelen.some((d) => d.doel === '*'));
});

test('standaard: kritiek doet mee, een waarschuwing en herstel niet', () => {
  const neer = bel.nodig({ ip: '192.168.1.5', soort: 'host neer', ernst: 'kritiek' });
  assert.equal(neer.bellen, true, neer.reden);
  assert.equal(bel.nodig({ ip: '192.168.1.5', soort: 'poort open', ernst: 'waarschuwing' }).bellen, false);
  assert.equal(bel.nodig({ ip: '192.168.1.5', soort: 'host online', ernst: 'info' }).bellen, false);
});

test('een eigen regel per doel gaat vóór de standaard', async () => {
  const r = await alsJson('/api/belregels', { method: 'POST', lichaam: { doel: '192.168.1.9', niveau: 'nooit', soorten: [] } });
  assert.equal(r.status, 200);
  const eigen = bel.nodig({ ip: '192.168.1.9', soort: 'host neer', ernst: 'kritiek' });
  assert.equal(eigen.bellen, false);
  assert.match(eigen.reden, /nooit/);
  assert.equal(bel.nodig({ ip: '192.168.1.8', soort: 'host neer', ernst: 'kritiek' }).bellen, true);
});

test('een meldingssoort als uitzondering belt ook bij een laag niveau', async () => {
  await alsJson('/api/belregels', { method: 'POST', lichaam: { doel: '192.168.1.9', niveau: 'nooit', soorten: ['poort open'] } });
  const uit = bel.nodig({ ip: '192.168.1.9', soort: 'poort open', ernst: 'waarschuwing' });
  assert.equal(uit.bellen, true, uit.reden);
  assert.match(uit.reden, /uitzondering/);
  assert.equal(bel.nodig({ ip: '192.168.1.9', soort: 'poort dicht', ernst: 'waarschuwing' }).bellen, false);
});

test('in de stilte-uren belt alleen kritiek', async () => {
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: {
    jarvis_standaard: 'alles', jarvis_stil_van: hhmm(-5), jarvis_stil_tot: hhmm(5),
  } });
  const stil = bel.nodig({ ip: '192.168.1.8', soort: 'poort open', ernst: 'waarschuwing' });
  assert.equal(stil.bellen, false);
  assert.match(stil.reden, /stilte-uren/);
  assert.equal(bel.nodig({ ip: '192.168.1.8', soort: 'host neer', ernst: 'kritiek' }).bellen, true, 'kritiek moet ook s nachts bellen');

  // Buiten de stilte-uren mag diezelfde waarschuwing wel.
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_stil_van: hhmm(60), jarvis_stil_tot: hhmm(120) } });
  const vrij = bel.nodig({ ip: '192.168.1.8', soort: 'poort open', ernst: 'waarschuwing' });
  assert.equal(vrij.bellen, true, vrij.reden);
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_standaard: 'kritiek' } });
});

test('onderhoud laat Jarvis niet bellen', () => {
  const alert = maakAlert('host neer', 'kritiek', '192.168.1.30');
  db.prepare('INSERT INTO onderhoud(ip,van,tot,reden,aangemaakt) VALUES(?,?,?,?,?)')
    .run('192.168.1.30', '', new Date(Date.now() + 3600e3).toISOString(), 'test', new Date().toISOString());
  const uit = bel.nodig(alert);
  assert.equal(uit.bellen, false);
  assert.match(uit.reden, /onderhoud/);
  db.prepare('DELETE FROM onderhoud WHERE ip=?').run('192.168.1.30');
});

test('met de schakelaar uit belt de monitor niet', async () => {
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_aan: false } });
  assert.equal(bel.nodig({ ip: '192.168.1.8', soort: 'host neer', ernst: 'kritiek' }).bellen, false);
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_aan: true } });
});

test('de spreektekst gebruikt de hostnaam en nooit het IP-adres', () => {
  db.prepare('INSERT INTO hosts(ip,naam) VALUES(?,?) ON CONFLICT(ip) DO UPDATE SET naam=excluded.naam').run('192.168.1.77', 'Truenas');
  const neer = bel.tekst({ ip: '192.168.1.77', soort: 'host neer', bericht: 'Host is niet meer bereikbaar (geen open poorten)' });
  assert.equal(neer, 'Tom, met Jarvis. Truenas is niet meer bereikbaar');
  assert.ok(!neer.includes('192.168.1.77'));
  const herstel = bel.tekst({ ip: '192.168.1.77', soort: 'host online', bericht: 'Host is weer bereikbaar' });
  assert.equal(herstel, 'Tom, met Jarvis. Truenas is weer bereikbaar');
});

test('een nieuwe melding laat Jarvis echt bellen en zet bel_op', async () => {
  const alert = maakAlert('host neer', 'kritiek', '192.168.1.77', 'Host is niet meer bereikbaar (geen open poorten)');
  const voor = nepJarvis.verzoeken.length;
  const besluit = bel.bijMelding(alert);
  assert.equal(besluit.bellen, true, besluit.reden);
  await wacht(400);
  assert.equal(nepJarvis.verzoeken.length, voor + 1, 'de nep-Jarvis is niet gebeld');
  assert.equal(nepJarvis.verzoeken[voor].tekst, 'Tom, met Jarvis. Truenas is niet meer bereikbaar');
  assert.equal(nepJarvis.verzoeken[voor].reden, 'melding host neer');
  const na = db.prepare('SELECT bel_op FROM alerts WHERE id=?').get(alert.id);
  assert.ok(na.bel_op, 'bel_op is niet gevuld');
  const gebeurtenis = db.prepare("SELECT tekst FROM gebeurtenissen WHERE soort='jarvis' AND ip=? ORDER BY id DESC").get('192.168.1.77');
  assert.match(gebeurtenis.tekst, /Jarvis gebeld/);
  const laatste = db.prepare("SELECT waarde FROM instellingen WHERE sleutel='jarvis_laatst'").get();
  assert.ok(laatste && laatste.waarde, 'jarvis_laatst is niet gezet');
});

test('een melding die niet mag bellen laat de telefoon met rust', async () => {
  const alert = maakAlert('poort open', 'waarschuwing', '192.168.1.66', 'Nieuwe open poort(en): 4444');
  const voor = nepJarvis.verzoeken.length;
  const besluit = bel.bijMelding(alert);
  assert.equal(besluit.bellen, false);
  await wacht(200);
  assert.equal(nepJarvis.verzoeken.length, voor);
});

test('een kapotte Jarvis laat de melding bestaan en logt de fout', async () => {
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_url: 'http://127.0.0.1:9' } });
  const begon = Date.now();
  const r = await alsJson('/api/belregels/test', { method: 'POST', lichaam: {} });
  assert.equal(r.status, 502);
  assert.match(r.data.fout, /niet bereikbaar/, 'de melding zegt niet dat Jarvis onbereikbaar is');
  assert.ok(Date.now() - begon < 3000, 'de monitor bleef te lang wachten op een Jarvis die er niet is');
  const mislukt = db.prepare("SELECT tekst FROM gebeurtenissen WHERE soort='jarvis' AND ip='' ORDER BY id DESC").get();
  assert.match(mislukt.tekst, /Testbelletje mislukte: .*niet bereikbaar/);
  const st = await alsJson('/api/instellingen');
  assert.match(st.data.jarvis_laatst_fout, /fetch failed|mislukte/);
  const alert = maakAlert('host neer', 'kritiek', '192.168.1.55', 'Host is niet meer bereikbaar');
  const besluit = bel.bijMelding(alert);
  assert.equal(besluit.bellen, true);
  await wacht(400);
  const gebeurtenis = db.prepare("SELECT tekst FROM gebeurtenissen WHERE soort='jarvis' AND ip=? ORDER BY id DESC").get('192.168.1.55');
  assert.match(gebeurtenis.tekst, /mislukte/);
  const weer = await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_url: 'http://127.0.0.1:' + nepJarvis.poort } });
  assert.equal(weer.status, 200);
});

test('het testbelletje belt de nep-Jarvis met een korte tekst', async () => {
  const voor = nepJarvis.verzoeken.length;
  const r = await alsJson('/api/belregels/test', { method: 'POST', lichaam: {} });
  assert.equal(r.status, 200);
  assert.equal(nepJarvis.verzoeken.length, voor + 1);
  assert.match(nepJarvis.verzoeken[voor].tekst, /^Tom, met Jarvis\. /);
});

test('een eigen regel wissen laat het doel weer de standaard volgen', async () => {
  const r = await alsJson('/api/belregels', { method: 'POST', lichaam: { doel: '192.168.1.9', niveau: '', soorten: [] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.gewist, true);
  assert.equal(bel.nodig({ ip: '192.168.1.9', soort: 'host neer', ernst: 'kritiek' }).bellen, true);
});

test('een onbekend niveau en een leeg doel worden geweigerd', async () => {
  assert.equal((await alsJson('/api/belregels', { method: 'POST', lichaam: { doel: '192.168.1.9', niveau: 'altijd', soorten: [] } })).status, 400);
  assert.equal((await alsJson('/api/belregels', { method: 'POST', lichaam: { niveau: 'kritiek' } })).status, 400);
  assert.equal((await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_standaard: 'soms' } })).status, 400);
});

test('de agent-API laat per melding zien of Jarvis zou bellen', async () => {
  const token = db.prepare("SELECT waarde FROM instellingen WHERE sleutel='agent_token'").get().waarde;
  const r = await fetch(basis + '/api/agent/alerts', { headers: { authorization: 'Bearer ' + token } });
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(d.alerts) && d.alerts.length > 0);
  for (const a of d.alerts) {
    assert.equal(typeof a.bellen, 'boolean');
    assert.equal(typeof a.bel_reden, 'string');
  }
  const regels = await (await fetch(basis + '/api/agent/belregels', { headers: { authorization: 'Bearer ' + token } })).json();
  assert.equal(regels.standaard, 'kritiek');
  assert.ok(Array.isArray(regels.regels));
  assert.ok(regels.labels.kritiek);
});

test('een Jarvis die niet antwoordt geeft snel een duidelijke melding in plaats van een langdurige 502', async () => {
  // Een nep-Jarvis die de gezondheidscontrole netjes beantwoordt maar de oproep
  // laat hangen: precies het gedrag dat de monitor eerder 45 seconden liet wachten.
  const traag = http.createServer((vraag, antwoord) => {
    if (vraag.url.startsWith('/health')) {
      antwoord.writeHead(200, { 'content-type': 'application/json' });
      return antwoord.end('{"status":"ok"}');
    }
    // bewust nooit antwoorden
  });
  await new Promise((r) => traag.listen(0, '127.0.0.1', r));
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_url: 'http://127.0.0.1:' + traag.address().port } });
  const begon = Date.now();
  const r = await alsJson('/api/belregels/test', { method: 'POST', lichaam: {} });
  const duur = Date.now() - begon;
  assert.equal(r.status, 502);
  assert.match(r.data.fout, /antwoordde niet binnen/, 'de melding legt niet uit dat Jarvis niet antwoordde');
  assert.ok(duur < 5000, 'de monitor wachtte ' + duur + ' ms, dat is te lang');
  const st = await alsJson('/api/instellingen');
  assert.match(st.data.jarvis_laatst_fout, /antwoordde niet binnen/);
  await alsJson('/api/instellingen', { method: 'PATCH', lichaam: { jarvis_url: 'http://127.0.0.1:' + nepJarvis.poort } });
  traag.closeAllConnections?.();
  traag.close();
});
