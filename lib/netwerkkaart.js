// Netwerkkaart: de hosts en apparaten die dit dashboard al kent als één
// topologie — een gateway in het midden met de bekende knooppunten eromheen.
//
// Dit is puur rekenwerk: geen netwerk, geen bestanden, geen DOM. Daardoor kan
// de kaart zonder browser nagerekend en getest worden, en blijft de weergave
// (de SVG in public/index.html) een dun laagje dat alleen tekent wat hier
// uitkomt.
//
// Het idee — een netwerkdiagram dat zichzelf bijwerkt — is vergeleken met
// scanopy, maar alles hier is eigen code: geen regel, tekst of asset overgenomen.

// Kleur per toestand hoort bij de huisstijl van het dashboard; de UI gebruikt
// deze sleutels om knopen en lijnen te kleuren, de legenda licht ze toe.
const TOESTANDEN = [
  { sleutel: 'ok', label: 'online', kleur: 'groen' },
  { sleutel: 'neer', label: 'offline', kleur: 'rood' },
  { sleutel: 'onderhoud', label: 'in onderhoud', kleur: 'amber' },
  { sleutel: 'onbekend', label: 'nog niet gemeten', kleur: 'grijs' },
];

// De status die een host (uit de IP-lijst) heeft. `beeld` van de server geeft
// al een `status`; is die er niet, dan leiden we hem af uit `ok`, zodat de
// functie ook los te gebruiken is.
function hostStatus(host) {
  if (!host) return 'onbekend';
  if (host.status) return String(host.status);
  if (host.ok === true) return 'ok';
  if (host.ok === false) return 'neer';
  return 'onbekend';
}

// De status van een apparaat (UniFi, TrueNAS, generiek). Alleen 'ok' is online;
// een fout, een stilgevallen meting of een onbekende toestand telt als niet
// online, zodat de kaart nooit een apparaat groen maakt dat niets meer meldt.
function apparaatStatus(apparaat) {
  if (!apparaat) return 'onbekend';
  const status = String(apparaat.status || '');
  if (status === 'ok') return 'ok';
  if (status === 'fout' || status === 'stil') return 'neer';
  return 'onbekend';
}

// Het adres achter de URL van een apparaat, zonder poort. Zo kan een apparaat
// als 192.168.1.41 ook echt als 192.168.1.41 op de kaart staan; lukt dat niet
// (een domeinnaam), dan blijft de hostnaam staan.
function adresVanUrl(url) {
  const tekst = String(url || '').trim();
  if (!tekst) return '';
  const m = tekst.match(/^[a-z]+:\/\/([^/:?#]+)/i);
  return m ? m[1] : tekst;
}

// Onthoudt de laatste meting per knooppunt: de tijd die de server al bijhoudt
// (laatste_scan bij een host, laatste bij een apparaat).
function laatsteVan(bron) {
  return (bron && (bron.laatste_scan || bron.laatste)) || '';
}

// De poorten die de app al kent, als lijst met nummers.
function poortenVan(host) {
  const p = host && host.poorten;
  if (!Array.isArray(p)) return [];
  return p.filter((x) => Number.isInteger(x)).sort((a, b) => a - b);
}

// Het eigen adres (hostnaam) dat de scan of de reverse-DNS opleverde.
function hostnaamVan(host) {
  return (host && (host.hostnaam || host.naam)) || '';
}

function rond(x) { return Math.round(x); }

// Positie van de knooppunten rond de gateway in het midden. Gelijkmatig over
// een cirkel, zodat de kaart bij weinig en veel knooppunten leesbaar blijft.
// Bij nul knooppunten staat alleen de gateway er.
function plaatsRond(randen, breedte, hoogte) {
  const cx = breedte / 2;
  const cy = hoogte / 2;
  const straalX = Math.max(90, Math.min(breedte / 2 - 80, breedte * 0.36));
  const straalY = Math.max(80, Math.min(hoogte / 2 - 70, hoogte * 0.34));
  const n = randen.length;
  randen.forEach((knoop, i) => {
    if (n <= 1) {
      // Eén knooppunt: recht onder de gateway, zodat het niet bovenop ligt.
      knoop.x = rond(cx);
      knoop.y = rond(cy + straalY);
      return;
    }
    const hoek = (i / n) * Math.PI * 2 - Math.PI / 2;
    knoop.x = rond(cx + Math.cos(hoek) * straalX);
    knoop.y = rond(cy + Math.sin(hoek) * straalY);
  });
}

// De legenda hoort bij de kaart: welke kleur betekent welke toestand, plus de
// gateway zelf zodat duidelijk is wat het middelpunt voorstelt.
function legenda() {
  return [
    { kleur: 'groen', label: 'online', soort: 'status' },
    { kleur: 'rood', label: 'offline', soort: 'status' },
    { kleur: 'amber', label: 'in onderhoud', soort: 'status' },
    { kleur: 'grijs', label: 'nog niet gemeten', soort: 'status' },
    { kleur: 'blauw', label: 'gateway / subnet', soort: 'knoop' },
  ];
}

// De hele kaart opbouwen uit wat de app al weet. `hosts` en `apparaten` zijn de
// beelden die de server elders ook al maakt; hier wordt niets gemeten.
function maakKaart({ hosts = [], apparaten = [], gateway = '192.168.1.1', subnet = '192.168.1.0/24', breedte = 900, hoogte = 620 } = {}) {
  const knooppunten = [];
  const verbindingen = [];

  // De gateway staat vast in het midden: daar komen alle verbindingen vandaan.
  const cx = rond(breedte / 2);
  const cy = rond(hoogte / 2);
  knooppunten.push({
    id: 'gateway', soort: 'gateway', naam: 'Gateway', ip: String(gateway || ''),
    status: 'ok', x: cx, y: cy, poorten: [], laatste: '', hostnaam: '',
  });

  const randen = [];

  for (const h of Array.isArray(hosts) ? hosts : []) {
    if (!h || !h.ip) continue;
    randen.push({
      id: 'host:' + h.ip, soort: 'host',
      naam: h.naam || h.hostnaam || h.ip, ip: String(h.ip),
      hostnaam: hostnaamVan(h), status: hostStatus(h),
      poorten: poortenVan(h), laatste: laatsteVan(h), url: '',
    });
  }

  for (const a of Array.isArray(apparaten) ? apparaten : []) {
    if (!a) continue;
    const id = a.id !== undefined && a.id !== null ? a.id : a.naam;
    const adres = adresVanUrl(a.url);
    randen.push({
      id: 'apparaat:' + id, soort: 'apparaat',
      naam: a.naam || adres || String(id), ip: adres,
      hostnaam: a.naam || '', status: apparaatStatus(a),
      poorten: [], laatste: laatsteVan(a), url: String(a.url || ''),
    });
  }

  plaatsRond(randen, breedte, hoogte);

  for (const knoop of randen) {
    knooppunten.push(knoop);
    // Elke verbinding loopt vanaf de gateway naar het knooppunt. De toestand van
    // de lijn volgt die van het knooppunt: een offline knooppunt krijgt een rode
    // (onderbroken) lijn.
    verbindingen.push({ van: 'gateway', naar: knoop.id, status: knoop.status });
  }

  return {
    gateway: String(gateway || ''),
    subnet: String(subnet || ''),
    breedte, hoogte,
    knooppunten,
    verbindingen,
    tel: { hosts: randen.filter((k) => k.soort === 'host').length, apparaten: randen.filter((k) => k.soort === 'apparaat').length },
    legenda: legenda(),
  };
}

module.exports = {
  maakKaart, hostStatus, apparaatStatus, adresVanUrl, poortenVan, plaatsRond, legenda, TOESTANDEN,
};
