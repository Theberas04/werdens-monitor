'use strict';
// Test: de koffer-luisteraar op zijn eigen poort. Start de app als los proces met KOFFER_POORT
// gezet en controleert dat daar alleen de koffer-routes bestaan (POST /meld, POST /api/koffer/stand,
// /healthz) en niets van het dashboard. Zet KOFFER_POORT=0 in een tweede proef: dan luistert er
// niets op die poort.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const WORTEL = path.join(__dirname, '..');

function vrijepoort() {
  return new Promise((klaar, mis) => {
    const s = net.createServer();
    s.once('error', mis);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => klaar(p));
    });
  });
}

async function wachtOp(url, ms = 15000) {
  const eind = Date.now() + ms;
  while (Date.now() < eind) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return r;
    } catch { /* nog niet bereikbaar */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('niet bereikbaar binnen de tijd: ' + url);
}

test('de koffer-luisteraar bedient alleen de koffer-routes', async (t) => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-koffer-'));
  const dashboard = await vrijepoort();
  const koffer = await vrijepoort();

  const kind = spawn(process.execPath, ['server.js'], {
    cwd: WORTEL,
    env: {
      ...process.env,
      PORT: String(dashboard),
      PUBLIEK_POORT: '0',
      KOFFER_POORT: String(koffer),
      KOFFER_BIND: '0.0.0.0',
      DB_PATH: path.join(TMP, 'monitor.db'),
      ADMIN_PASSWORD: 'testwachtwoord123',
      GITHUB_TOKEN: '',
      SLACK_WEBHOOK: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let log = '';
  kind.stdout.on('data', (b) => { log += b.toString(); });
  kind.stderr.on('data', (b) => { log += b.toString(); });

  t.after(() => {
    try { kind.kill('SIGKILL'); } catch { /* al weg */ }
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  const kofferBasis = 'http://127.0.0.1:' + koffer;
  const dashboardBasis = 'http://127.0.0.1:' + dashboard;

  const h = await wachtOp(kofferBasis + '/healthz');
  assert.equal(h.status, 200);
  assert.match(log, new RegExp('Koffers luisteren op 0\\.0\\.0\\.0:' + koffer), 'het log noemt de koffer-poort');

  // POST /meld neemt een stand aan.
  const r = await fetch(kofferBasis + '/meld', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ machine: 'SET-01', tijd: new Date().toISOString() }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).machine, 'SET-01');

  // Al het andere bestaat hier niet.
  for (const pad of ['/api/overzicht', '/api/koffers', '/api/instellingen', '/', '/index.html']) {
    const x = await fetch(kofferBasis + pad);
    assert.equal(x.status, 404, pad + ' hoort hier 404 te geven');
  }

  // Het dashboard blijft gewoon werken.
  assert.equal((await wachtOp(dashboardBasis + '/healthz')).status, 200);
});

test('met KOFFER_POORT=0 luistert er niets op de koffer-poort', async (t) => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-kofferuit-'));
  const dashboard = await vrijepoort();
  const koffer = await vrijepoort();

  const kind = spawn(process.execPath, ['server.js'], {
    cwd: WORTEL,
    env: {
      ...process.env,
      PORT: String(dashboard),
      PUBLIEK_POORT: '0',
      KOFFER_POORT: '0',
      DB_PATH: path.join(TMP, 'monitor.db'),
      ADMIN_PASSWORD: 'testwachtwoord123',
      GITHUB_TOKEN: '',
      SLACK_WEBHOOK: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    try { kind.kill('SIGKILL'); } catch { /* al weg */ }
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  const dashboardBasis = 'http://127.0.0.1:' + dashboard;
  assert.equal((await wachtOp(dashboardBasis + '/healthz')).status, 200, 'het dashboard draait');

  let geweigerd = false;
  try {
    await fetch('http://127.0.0.1:' + koffer + '/healthz');
  } catch {
    geweigerd = true;
  }
  assert.equal(geweigerd, true, 'de koffer-poort staat uit');
});
