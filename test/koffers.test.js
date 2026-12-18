'use strict';
// Tests voor de flightcase-laag (lib/koffers.js). Geen echt netwerk: de fetch wordt meegegeven.
const test = require('node:test');
const assert = require('node:assert');
const k = require('../lib/koffers');

const NU = Date.parse('2026-03-01T12:00:00Z');

function antwoord(data, ok = true, status = 200) {
  return { ok, status, json: async () => data };
}

// Een fetch die per url antwoordt; een url die er niet in staat gooit een netwerkfout.
function nepFetch(tabel, fouten = {}) {
  return async (url) => {
    if (fouten[url]) throw new Error(fouten[url]);
    if (tabel[url]) return tabel[url];
    throw new Error('geen verbinding');
  };
}

test('bronUrls: een kaal adres levert eerst het meldpunt en dan een koffer rechtstreeks', () => {
  const urls = k.bronUrls('192.168.1.40');
  assert.equal(urls[0], 'http://192.168.1.40:8090/koffers');
  assert.ok(urls.includes('http://192.168.1.40:8080/status.json'));
});

test('bronUrls: een adres met een pad blijft zoals het is', () => {
  assert.deepEqual(k.bronUrls('http://192.168.1.9:9000/koffers?x=1'), ['http://192.168.1.9:9000/koffers?x=1']);
});

test('bronUrls: met een eigen poort blijven we bij die poort', () => {
  const urls = k.bronUrls('192.168.1.9:9000');
  assert.deepEqual(urls, ['http://192.168.1.9:9000/koffers', 'http://192.168.1.9:9000/status.json']);
});

test('parseBronnen: naam=adres, zonder naam heet de bron meldpunt, onzin wordt gemeld', () => {
  const { bronnen, fouten } = k.parseBronnen('studio=192.168.1.109:8090, 192.168.1.40\nkapot=');
  assert.equal(bronnen.length, 2);
  assert.equal(bronnen[0].naam, 'studio');
  assert.equal(bronnen[1].naam, 'meldpunt');
  assert.equal(fouten.length, 1);
  assert.match(fouten[0], /geen adres/);
});

test('leeftijdVan: het tijdstip van ontvangst gaat voor het uur van de koffer', () => {
  const uit = k.leeftijdVan({ ontvangen: '2026-03-01T11:59:30Z', tijd: '2026-03-01T09:00:00Z' }, NU);
  assert.equal(uit.seconden, 30);
  assert.equal(uit.grondslag, 'ontvangen');
});

test('leeftijdVan: zonder leesbaar tijdstip geen leeftijd', () => {
  assert.deepEqual(k.leeftijdVan({ machine: 'SET-02' }, NU), { seconden: null, grondslag: '' });
});

test('regelVan: een stand van 30 seconden oud is vers', () => {
  const regel = k.regelVan({ machine: 'SET-02', activiteit: 'innemen', tijd: '2026-03-01T11:59:30Z',
    voortgang: { percent: 42, files_done: 3, files_total: 10, mbps: 610 } }, { nuMs: NU });
  assert.equal(regel.verouderd, false);
  assert.equal(regel.leeftijd_seconden, 30);
  assert.equal(regel.voortgang_tekst, '3/10 bestanden');
  assert.equal(regel.reden, '');
});

test('regelVan: ouder dan vijf minuten heet verouderd, met de reden erbij', () => {
  const regel = k.regelVan({ machine: 'SET-03', tijd: '2026-03-01T11:54:00Z' }, { nuMs: NU });
  assert.equal(regel.verouderd, true);
  assert.equal(regel.leeftijd_seconden, 360);
  assert.match(regel.reden, /6 minuten oud/);
});

test('regelVan: precies op de drempel is nog vers', () => {
  const regel = k.regelVan({ machine: 'SET-02', tijd: '2026-03-01T11:55:00Z' }, { nuMs: NU });
  assert.equal(regel.verouderd, false);
});

test('regelVan: zonder tijdstip is het bericht verouderd, niet vers', () => {
  const regel = k.regelVan({ machine: 'SET-02' }, { nuMs: NU });
  assert.equal(regel.verouderd, true);
  assert.equal(regel.leeftijd_tekst, 'onbekend');
  assert.match(regel.reden, /geen tijdstip/);
});

test('regelVan: zonder locatie zeggen we dat er niets is, niet een leeg vak', () => {
  const regel = k.regelVan({ machine: 'SET-02', tijd: '2026-03-01T11:59:30Z' }, { nuMs: NU });
  assert.equal(regel.locatie, null);
  assert.equal(regel.locatie_tekst, '');
  assert.equal(regel.kaart_url, '');
  assert.equal(regel.afstand_km, null);
});

test('regelVan: een locatie met coördinaten krijgt een kaartlink en een afstand', () => {
  const eigen = { naam: 'Studio', lat: 52.3791, lon: 4.9003, coordinaten: '52.3791, 4.9003' };
  const regel = k.regelVan({
    machine: 'SET-02', tijd: '2026-03-01T11:59:30Z',
    locatie: { naam: 'Set 2', adres: 'Hilversum', lat: 52.0907, lon: 5.1214 },
  }, { nuMs: NU, eigenLocatie: eigen });
  assert.equal(regel.locatie_tekst, 'Set 2, Hilversum');
  assert.match(regel.kaart_url, /^https:\/\/www\.openstreetmap\.org\/\?mlat=52\.0907&mlon=5\.1214/);
  assert.ok(regel.afstand_km > 33 && regel.afstand_km < 37, 'Amsterdam-Utrecht hoort ongeveer 35 km te zijn');
  assert.equal(regel.richting, 'zuidzuidoost', 'Utrecht ligt zuidzuidoost van Amsterdam');
  assert.match(regel.afstand_tekst, /ongeveer 3[0-9] km/);
});

test('regelVan: een halve coördinaat is geen coördinaat', () => {
  const regel = k.regelVan({ machine: 'SET-02', locatie: { naam: 'Set 2', lat: 52.09 } }, { nuMs: NU });
  assert.equal(regel.locatie.lat, null);
  assert.equal(regel.locatie.coordinaten, '');
  assert.equal(regel.kaart_url, '');
});

test('regelVan: een locatie zonder naam heet zo, niet leeg', () => {
  const regel = k.regelVan({ machine: 'SET-02', locatie: { lat: 52.0907, lon: 5.1214 } }, { nuMs: NU });
  assert.equal(regel.locatie_tekst, '52.0907, 5.1214');
});

test('afstandKm: hetzelfde punt is 0 km, en zonder coördinaten komt er niets', () => {
  const punt = { lat: 52.1, lon: 5.1 };
  assert.equal(k.afstandKm(punt, punt), 0);
  assert.equal(k.afstandKm(punt, { lat: null, lon: null }), null);
});

test('kompasrichting: noord, zuid, oost en west kloppen', () => {
  const hier = { lat: 52, lon: 5 };
  assert.equal(k.kompasrichting(hier, { lat: 53, lon: 5 }), 'noord');
  assert.equal(k.kompasrichting(hier, { lat: 51, lon: 5 }), 'zuid');
  assert.equal(k.kompasrichting(hier, { lat: 52, lon: 6 }), 'oost');
  assert.equal(k.kompasrichting(hier, { lat: 52, lon: 4 }), 'west');
});

test('afstandTekst: onder een kilometer in meters, en een koffer in de studio is geen 0 m', () => {
  assert.equal(k.afstandTekst(0.85), 'ongeveer 850 m');
  assert.equal(k.afstandTekst(42.4), 'ongeveer 42 km');
  assert.equal(k.afstandTekst(0), 'op dezelfde plek als de studio');
  assert.equal(k.afstandTekst(null), '');
});

test('haalBron: een meldpunt antwoordt met alle koffers tegelijk', async () => {
  const bron = { naam: 'studio', adres: '192.168.1.109:8090',
    urls: ['http://192.168.1.109:8090/koffers'] };
  const uit = await k.haalBron(bron, {
    nuMs: NU,
    fetchFn: nepFetch({ 'http://192.168.1.109:8090/koffers': antwoord({
      meldpunt: { versie: 1, koffers: 2 },
      regels: [
        { naam: 'SET-02', gevonden: true, verouderd: false, leeftijd_seconden: 20,
          status: { machine: 'SET-02', activiteit: 'innemen', tijd: '2026-03-01T11:59:40Z',
            locatie: { naam: 'Set 2', lat: 52.1, lon: 5.1 } } },
        { naam: 'SET-03', gevonden: false, reden: 'statusbestand onleesbaar' },
      ],
    }) }),
  });
  assert.equal(uit.fout, '');
  assert.equal(uit.gebruikte_url, 'http://192.168.1.109:8090/koffers');
  assert.equal(uit.koffers.length, 2);
  assert.equal(uit.koffers[0].naam, 'SET-02');
  assert.equal(uit.koffers[0].locatie_tekst, 'Set 2');
  assert.equal(uit.koffers[1].gevonden, false);
  assert.equal(uit.koffers[1].verouderd, true);
  assert.match(uit.koffers[1].reden, /onleesbaar/);
});

test('haalBron: een koffer rechtstreeks levert één stand', async () => {
  const bron = { naam: 'set-2', adres: '192.168.1.40', urls: ['http://192.168.1.40:8080/status.json'] };
  const uit = await k.haalBron(bron, {
    nuMs: NU,
    fetchFn: nepFetch({ 'http://192.168.1.40:8080/status.json': antwoord({
      machine: 'SET-02', activiteit: 'rust', tijd: '2026-03-01T11:59:00Z' }) }),
  });
  assert.equal(uit.koffers.length, 1);
  assert.equal(uit.koffers[0].rechtstreeks, true);
  assert.equal(uit.koffers[0].verouderd, false);
});

test('haalBron: een bron die niet antwoordt geeft een fout met de geprobeerde adressen', async () => {
  const bron = { naam: 'set-2', adres: '192.168.1.40', urls: ['http://192.168.1.40:8090/koffers'] };
  const uit = await k.haalBron(bron, { nuMs: NU, fetchFn: nepFetch({}, { 'http://192.168.1.40:8090/koffers': 'geen verbinding' }) });
  assert.deepEqual(uit.koffers, []);
  assert.match(uit.fout, /niet te lezen/);
  assert.match(uit.fout, /geen verbinding/);
});

test('haalBron: een leeg meldpunt is geen fout', async () => {
  const bron = { naam: 'studio', adres: '192.168.1.109:8090',
    urls: ['http://192.168.1.109:8090/koffers'] };
  const uit = await k.haalBron(bron, {
    nuMs: NU,
    fetchFn: nepFetch({ 'http://192.168.1.109:8090/koffers': antwoord({ meldpunt: { versie: 1, koffers: 0 }, regels: [] }) }),
  });
  assert.equal(uit.fout, '');
  assert.deepEqual(uit.koffers, []);
});

test('haalKoffers: één kapotte bron houdt de andere niet tegen, en storingen staan bovenaan', async () => {
  const fetchFn = nepFetch({
    'http://192.168.1.109:8090/koffers': antwoord({ meldpunt: { versie: 1, koffers: 1 },
      regels: [{ naam: 'SET-02', status: { machine: 'SET-02', tijd: '2026-03-01T11:59:50Z' } }] }),
    'http://192.168.1.50:8080/status.json': antwoord({ machine: 'SET-09', tijd: '2026-03-01T10:00:00Z' }),
  });
  const uit = await k.haalKoffers('studio=192.168.1.109:8090\nset-9=192.168.1.50', { nuMs: NU, fetchFn });
  assert.equal(uit.koffers.length, 2);
  assert.equal(uit.koffers[0].naam, 'SET-09', 'de verouderde koffer hoort bovenaan');
  assert.equal(uit.koffers[0].verouderd, true);
  assert.equal(uit.koffers[1].naam, 'SET-02');
  assert.deepEqual(uit.fouten, []);
  assert.equal(uit.bronnen.length, 2);
  assert.equal(uit.op, new Date(NU).toISOString());
});

test('haalKoffers: zonder bronnen komt er een lege lijst zonder fout', async () => {
  const uit = await k.haalKoffers('', { nuMs: NU, fetchFn: nepFetch({}) });
  assert.deepEqual(uit.koffers, []);
  assert.deepEqual(uit.bronnen, []);
  assert.deepEqual(uit.fouten, []);
});

test('haalKoffers: een typefout in de bronnenlijst komt als fout terug', async () => {
  const uit = await k.haalKoffers('kapot=', { nuMs: NU, fetchFn: nepFetch({}) });
  assert.equal(uit.fouten.length, 1);
});

test('eigenLocatieVan: leesbare JSON met coördinaten, anders niets', () => {
  const eigen = k.eigenLocatieVan('{"naam":"Studio Hilversum","lat":52.23,"lon":5.17}');
  assert.equal(eigen.naam, 'Studio Hilversum');
  assert.equal(eigen.coordinaten, '52.2300, 5.1700');
  assert.equal(k.eigenLocatieVan('{"naam":"Studio"}'), null);
  assert.equal(k.eigenLocatieVan('geen json'), null);
  assert.equal(k.eigenLocatieVan(''), null);
});

test('duurTekst: seconden, minuten, uren en dagen', () => {
  assert.equal(k.duurTekst(40), '40 seconden');
  assert.equal(k.duurTekst(3600), '60 minuten');
  assert.equal(k.duurTekst(7200), '2 uur');
  assert.equal(k.duurTekst(3 * 86400), '3 dagen');
});
