// De flightcase: waar elke koffer staat, wat hij doet en hoe vers dat bericht is.
//
// Een koffer is de pc in de flightcase met de kaartlezers en de SSD's eraan. Hij verhuist met de
// productie mee, dus hij staat zelden waar de rest staat. De innamesoftware op die machine
// (T. Werdens Media Ingest) schrijft zijn stand weg als klein JSON-bestand en stuurt hem naar het
// meldpunt in de studio of naar een gedeelde map. Dit dashboard leest die standen:
//
//   * een meldpunt-adres (bijv. 192.168.1.109:8090) levert alle koffers in één keer;
//   * een koffer-adres (bijv. 192.168.1.40, standaard poort 8080) levert één koffer rechtstreeks.
//
// Welke van de twee een adres is, raden we niet: we vragen het op en kijken naar de vorm van het
// antwoord. Een meldpunt antwoordt met een lijst regels, een koffer met één bericht.
//
// Twee dingen zitten daarom in de vorm van de gegevens:
//
//   * de leeftijd hoort bij de stand. Een stand zonder leesbaar tijdstip is een gok, dus zo'n
//     bericht heet verouderd en nooit "net binnen". Het tijdstip van ontvangst door het meldpunt
//     gaat voor op het uur van de koffer zelf: een koffer op een vreemd netwerk kan een verkeerde
//     klok hebben en de klok van de studio is de klok waarnaar Tom kijkt;
//   * de locatie komt van de koffer zelf. Ontbreekt die, dan zeggen we dat met zoveel woorden in
//     plaats van een leeg vak of een gok. Zijn er coördinaten, dan rekenen we de afstand en de
//     richting vanaf de eigen locatie (de studio) uit en is er een link naar de kaart.
const STANDAARD_KOFFERPOORT = 8080;
const STANDAARD_MELDPOINTPOORT = 8090;
const VEROUDERD_NA_SECONDEN = 300;
const AARDSTRAAL_KM = 6371.0088;
const RICHTINGEN = ['noord', 'noordnoordoost', 'noordoost', 'oostnoordoost', 'oost', 'oostzuidoost',
  'zuidoost', 'zuidzuidoost', 'zuid', 'zuidzuidwest', 'zuidwest', 'westzuidwest', 'west',
  'westnoordwest', 'noordwest', 'noordnoordwest'];

// ── adressen ─────────────────────────────────────────────────────────────────

function metSchema(adres) {
  const schoon = String(adres || '').trim().replace(/\/+$/, '');
  if (!schoon) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(schoon) ? schoon : 'http://' + schoon;
}

// De adressen die we voor één bron proberen, in deze volgorde. Staat er al een pad in, dan is dat
// het adres zelf en raden we niets. Anders: eerst het meldpunt op zijn eigen poort, dan een koffer
// rechtstreeks. Geeft iemand een poort op, dan blijft het bij die poort.
function bronUrls(adres) {
  const basis = metSchema(adres);
  if (!basis) return [];
  let u;
  try { u = new URL(basis); } catch { return []; }
  if (u.pathname && u.pathname !== '/') return [basis];
  const poortGegeven = /:\d+$/.test(u.host);
  const uit = [];
  if (poortGegeven) {
    uit.push(`${basis}/koffers`);
    uit.push(`${basis}/status.json`);
  } else {
    uit.push(`${u.protocol}//${u.hostname}:${STANDAARD_MELDPOINTPOORT}/koffers`);
    uit.push(`${u.protocol}//${u.hostname}:${STANDAARD_KOFFERPOORT}/status.json`);
    uit.push(`${basis}/koffers`);
    uit.push(`${basis}/status.json`);
  }
  return [...new Set(uit)];
}

// De bronnen uit de instellingen: één regel per bron, "naam=adres". Zonder naam heet de bron
// "meldpunt". Onzin wordt overgeslagen én gemeld, zodat een typefout zichtbaar is in plaats van
// stil te verdwijnen.
function parseBronnen(tekst) {
  const regels = String(tekst || '').split(/[\n,;]+/).map((r) => r.trim()).filter(Boolean);
  const bronnen = [];
  const fouten = [];
  for (const regel of regels) {
    const [ruwNaam, ...rest] = regel.split('=');
    const heeftNaam = rest.length > 0;
    const naam = heeftNaam ? ruwNaam.trim() : 'meldpunt';
    const adres = (heeftNaam ? rest.join('=') : ruwNaam).trim();
    if (!adres) { fouten.push(`'${regel}' heeft geen adres`); continue; }
    const urls = bronUrls(adres);
    if (!urls.length) { fouten.push(`'${regel}' is geen bruikbaar adres`); continue; }
    bronnen.push({ naam: naam || 'meldpunt', adres, urls });
  }
  return { bronnen, fouten };
}

// ── het meldadres dat de koffers invullen ─────────────────────────────────────
//
// De koffer-poort kan een eigen adres hebben (instelling koffer_url): een domeinnaam
// via een tunnel of reverse proxy die op het eigen IP en de poort van de koffer-poort
// uitkomt, net als de meldpagina via een Cloudflare-tunnelhostname. Dat eigen adres is
// het adres dat op de kaart staat en dat de koffers invullen. De regels zijn gelijk aan
// meld_url() in de innamesoftware:
//   * een kaal domein of host (koffer.werdensmedia.nl, 192.168.1.9:8082) wordt
//     http://<host>/meld, met de poort er alleen bij als die er stond;
//   * een volledige url met schema blijft staan (https blijft https), en een eigen pad
//     blijft zoals het is;
//   * staat er nog geen pad, dan komt er /meld achter; staat /meld er al, dan niet dubbel.
// Onzin (spaties, rare tekens, een leeg of onbekend schema) wordt geweigerd met een
// Nederlandse reden, zodat de bewaarkant hem met 400 kan afwijzen.

// Keuren en omzetten in één stap. { ok:true, adres } of { ok:false, fout }. Een leeg
// adres is ok en betekent "gebruik het afgeleide adres".
function parseKofferUrl(ruw) {
  const s = String(ruw == null ? '' : ruw).trim();
  if (!s) return { ok: true, leeg: true, adres: '' };
  if (/\s/.test(s)) return { ok: false, fout: 'Het eigen adres mag geen spaties bevatten.' };
  if (!/^[A-Za-z0-9._~:\/%+\-]+$/.test(s)) {
    return { ok: false, fout: 'Het eigen adres bevat ongeldige tekens; vul een domeinnaam of host in, '
      + 'bijvoorbeeld https://koffer.werdensmedia.nl.' };
  }
  if (/:\/\//.test(s) && !/^https?:\/\//i.test(s)) {
    return { ok: false, fout: 'Het eigen adres moet met http:// of https:// beginnen (of helemaal zonder '
      + 'schema, bijvoorbeeld koffer.werdensmedia.nl).' };
  }
  const metSchema = /^[a-z][a-z0-9+.\-]*:\/\//i.test(s) ? s : 'http://' + s;
  let u;
  try { u = new URL(metSchema); } catch {
    return { ok: false, fout: 'Dit is geen bruikbaar adres; vul een domeinnaam of host in, '
      + 'bijvoorbeeld https://koffer.werdensmedia.nl.' };
  }
  if (!u.hostname || !/^[a-z0-9.\-]+$/i.test(u.hostname) || /(^\.|\.$|\.\.)/.test(u.hostname)) {
    return { ok: false, fout: 'De hostnaam in het eigen adres klopt niet; vul een domeinnaam of host in.' };
  }
  const pad = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '/meld';
  return { ok: true, adres: u.protocol + '//' + u.host + pad };
}

// Het effectieve meldadres: het eigen adres als dat er is, anders het afgeleide adres
// (http op het eigen IP en de poort van de koffer-poort). Een onbruikbaar eigen adres
// valt veilig terug op het afgeleide adres; de bewaarkant weigert zulke onzin al.
function kofferAdres(eigenUrl, afgeleid) {
  const terugval = String(afgeleid == null ? '' : afgeleid);
  const ruw = String(eigenUrl == null ? '' : eigenUrl).trim();
  if (!ruw) return terugval;
  const uit = parseKofferUrl(ruw);
  return uit.ok && uit.adres ? uit.adres : terugval;
}

// ── tijd ─────────────────────────────────────────────────────────────────────

function duurTekst(seconden) {
  const s = Math.max(0, Number(seconden));
  if (!Number.isFinite(s)) return 'onbekend';
  if (s < 90) return Math.round(s) + ' seconden';
  if (s < 5400) return Math.round(s / 60) + ' minuten';
  if (s < 36 * 3600) return Math.round(s / 3600) + ' uur';
  return Math.round(s / 86400) + ' dagen';
}

function leeftijdVan(bericht, nuMs) {
  const eigen = Date.parse(String(bericht?.ontvangen || ''));
  const vanKoffer = Date.parse(String(bericht?.tijd || ''));
  const bron = Number.isFinite(eigen) ? 'ontvangen' : (Number.isFinite(vanKoffer) ? 'tijd' : '');
  const moment = Number.isFinite(eigen) ? eigen : vanKoffer;
  if (!bron) return { seconden: null, grondslag: '' };
  return { seconden: Math.round((nuMs - moment) / 1000), grondslag: bron };
}

// ── locatie ──────────────────────────────────────────────────────────────────

function locatieVan(bericht) {
  const ruw = bericht?.locatie;
  if (!ruw || typeof ruw !== 'object') return null;
  const naam = String(ruw.naam || '').trim();
  const adres = String(ruw.adres || '').trim();
  const lat = Number(ruw.lat);
  const lon = Number(ruw.lon);
  const heeftCoordinaten = Number.isFinite(lat) && Number.isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  if (!naam && !adres && !heeftCoordinaten) return null;
  return {
    naam,
    adres,
    lat: heeftCoordinaten ? lat : null,
    lon: heeftCoordinaten ? lon : null,
    coordinaten: heeftCoordinaten ? `${lat.toFixed(4)}, ${lon.toFixed(4)}` : '',
  };
}

function locatieTekst(locatie) {
  if (!locatie) return '';
  const delen = [locatie.naam, locatie.adres].filter(Boolean).join(', ');
  return delen || locatie.coordinaten;
}

function kaartUrl(locatie) {
  if (!locatie || locatie.lat === null || locatie.lon === null) return '';
  const lat = locatie.lat.toFixed(4);
  const lon = locatie.lon.toFixed(4);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;
}

function afstandKm(van, naar) {
  if (!van || !naar || van.lat === null || van.lon === null || naar.lat === null || naar.lon === null) {
    return null;
  }
  const rad = (g) => (g * Math.PI) / 180;
  const dLat = rad(naar.lat - van.lat);
  const dLon = rad(naar.lon - van.lon);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(van.lat)) * Math.cos(rad(naar.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * AARDSTRAAL_KM * Math.asin(Math.min(1, Math.sqrt(a))) * 100) / 100;
}

function kompasrichting(van, naar) {
  if (!van || !naar || van.lat === null || van.lon === null || naar.lat === null || naar.lon === null) {
    return '';
  }
  const rad = (g) => (g * Math.PI) / 180;
  const dLon = rad(naar.lon - van.lon);
  const y = Math.sin(dLon) * Math.cos(rad(naar.lat));
  const x = Math.cos(rad(van.lat)) * Math.sin(rad(naar.lat))
    - Math.sin(rad(van.lat)) * Math.cos(rad(naar.lat)) * Math.cos(dLon);
  const graden = (Math.atan2(y, x) * 180) / Math.PI;
  const vak = Math.round(((graden + 360) % 360) / 22.5) % 16;
  return RICHTINGEN[vak];
}

function afstandTekst(km) {
  if (km === null || km === undefined || !Number.isFinite(Number(km))) return '';
  const n = Number(km);
  if (n < 0.05) return 'op dezelfde plek als de studio';
  if (n < 1) return `ongeveer ${Math.round(n * 1000)} m`;
  return `ongeveer ${Math.round(n)} km`;
}

// ── het lezen zelf ───────────────────────────────────────────────────────────

function korteTekst(waarde, max = 120) {
  const s = String(waarde ?? '').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// De stand van één koffer omzetten naar wat het dashboard toont. Alles wat niet in het bericht
// staat blijft leeg; er wordt niets aangenomen.
function regelVan(bericht, { bronNaam = '', bronAdres = '', rechtstreeks = false, nuMs = Date.now(),
  eigenLocatie = null, drempel = VEROUDERD_NA_SECONDEN } = {}) {
  const { seconden, grondslag } = leeftijdVan(bericht, nuMs);
  const verouderd = seconden === null || seconden > drempel;
  const locatie = locatieVan(bericht);
  const afstand = eigenLocatie && locatie ? afstandKm(eigenLocatie, locatie) : null;
  const voortgang = bericht?.voortgang && typeof bericht.voortgang === 'object' ? bericht.voortgang : {};
  let reden = '';
  if (seconden === null) reden = 'van dit bericht is geen tijdstip bekend';
  else if (verouderd) reden = `het laatste bericht is ${duurTekst(seconden)} oud`;
  return {
    naam: korteTekst(bericht?.machine || bronNaam || 'koffer', 60),
    activiteit: korteTekst(bericht?.activiteit || 'rust', 40),
    kaart: korteTekst(bericht?.kaart, 60),
    productie: korteTekst(bericht?.productie, 80),
    versie: korteTekst(bericht?.versie, 20),
    voortgang_percent: Number.isFinite(Number(voortgang.percent)) ? Number(voortgang.percent) : null,
    voortgang_tekst: voortgang.files_total
      ? `${voortgang.files_done ?? '?'}/${voortgang.files_total} bestanden`
      : '',
    mbps: Number.isFinite(Number(voortgang.mbps)) ? Number(voortgang.mbps) : null,
    temperatuur: Number.isFinite(Number(bericht?.temperatuur)) ? Number(bericht.temperatuur) : null,
    schijven: Array.isArray(bericht?.schijven)
      ? bericht.schijven.slice(0, 6).map((s) => ({
        naam: korteTekst(s?.naam, 40),
        vrij_procent: Number.isFinite(Number(s?.vrij_procent)) ? Number(s.vrij_procent) : null,
        oordeel: korteTekst(s?.oordeel, 20),
        meetbaar: s?.meetbaar !== false,
        reden: korteTekst(s?.reden, 120),
      }))
      : [],
    waarschuwingen: Array.isArray(bericht?.waarschuwingen)
      ? bericht.waarschuwingen.slice(0, 5).map((w) => korteTekst(w, 160))
      : [],
    locatie,
    locatie_tekst: locatie ? (locatieTekst(locatie) || 'locatie zonder naam') : '',
    kaart_url: locatie ? kaartUrl(locatie) : '',
    afstand_km: afstand,
    afstand_tekst: afstand === null ? '' : afstandTekst(afstand),
    richting: (afstand === null || afstand < 0.05) ? '' : kompasrichting(eigenLocatie, locatie),
    tijd: korteTekst(bericht?.tijd, 40),
    ontvangen: korteTekst(bericht?.ontvangen, 40),
    leeftijd_seconden: seconden,
    leeftijd_tekst: seconden === null ? 'onbekend' : duurTekst(seconden),
    leeftijd_grondslag: grondslag,
    verouderd,
    gevonden: true,
    bron_naam: bronNaam,
    bron_adres: bronAdres,
    rechtstreeks,
    fout: '',
    reden,
  };
}

// ── de standen die dit dashboard zelf ontving ────────────────────────────────
// Een koffer kan zijn bericht ook rechtstreeks naar dit dashboard sturen (POST /meld). Die standen
// bewaren we in de database; hier maken we er dezelfde regel van als een opgehaalde bron, zodat de
// tab Koffers één lijst toont. Het moment van ontvangst door dit dashboard is de klok waarnaar je
// kijkt, net als bij een meldpunt: het uur van de koffer zelf kan fout staan.
function gepushteRegels(rijen, { nuMs = Date.now(), eigenLocatie = null, drempel = VEROUDERD_NA_SECONDEN } = {}) {
  return (rijen || []).map((rij) => {
    let bericht;
    try { bericht = JSON.parse(String(rij.bericht || '{}')); } catch { bericht = null; }
    if (!bericht || typeof bericht !== 'object') bericht = {};
    const machine = String(rij.machine || bericht.machine || 'koffer').trim();
    // Het tijdstip van ontvangst door dit dashboard gaat voor op het uur dat de koffer zelf meestuurt.
    const metTijd = { ...bericht, machine: bericht.machine || machine,
      ontvangen: rij.ontvangen || bericht.ontvangen };
    const regel = regelVan(metTijd, { nuMs, eigenLocatie, drempel,
      bronNaam: 'dit dashboard', bronAdres: 'dit dashboard', rechtstreeks: true });
    return { ...regel, gepusht: true };
  });
}

// Twee regels voor dezelfde machine: de versste wint. Een regel zonder leesbaar tijdstip telt als
// oud (oneindige leeftijd), zodat een verse bron altijd voorgaat op een stand met een onbekend uur.
function verser(a, b) {
  const s = (r) => (r.leeftijd_seconden === null || r.leeftijd_seconden === undefined
    ? Infinity : Number(r.leeftijd_seconden));
  return s(a) <= s(b) ? a : b;
}

// De opgehaalde bronnen en de gepushte standen samenvoegen tot één lijst: één regel per machine.
// Krijgt dezelfde machine zowel een push als een pull, dan blijft de versste staan en noemen we de
// andere bron erbij (andere_bron), zodat je ziet dat er twee wegen waren. Geen dubbele regels.
function voegSamen(opgehaald, gepusht) {
  const per = new Map();
  const zet = (r) => {
    const sleutel = String(r.naam || '').trim().toLowerCase() || ('#' + per.size);
    const bestaand = per.get(sleutel);
    if (!bestaand) { per.set(sleutel, { ...r, gepusht: !!r.gepusht, andere_bron: '' }); return; }
    const winnaar = verser(bestaand, r);
    const verliezer = winnaar === bestaand ? r : bestaand;
    per.set(sleutel, { ...winnaar, gepusht: !!winnaar.gepusht,
      andere_bron: verliezer.bron_naam || verliezer.andere_bron || '' });
  };
  // Eerst de gepushte standen: bij een gelijke leeftijd wint die, want dat zag dit dashboard zelf.
  for (const r of gepusht || []) zet(r);
  for (const r of opgehaald || []) zet(r);
  const uit = [...per.values()];
  uit.sort((a, b) => (Number(b.verouderd) - Number(a.verouderd))
    || String(a.naam).localeCompare(String(b.naam), 'nl'));
  return uit;
}

// Het antwoord van een meldpunt (/koffers of /status.json op het meldpunt) heeft een lijst regels;
// het antwoord van een koffer rechtstreeks is één bericht met een machine-naam.
function isMeldpuntAntwoord(data) {
  return Array.isArray(data?.regels) && (data?.meldpunt !== undefined || data.regels.length === 0);
}

function regelsUitMeldpunt(data, bron, opties) {
  return data.regels.map((rij) => {
    const bericht = rij?.status && typeof rij.status === 'object' ? rij.status : null;
    if (!bericht) {
      return {
        naam: korteTekst(rij?.naam || bron.naam, 60), activiteit: '', kaart: '', productie: '',
        versie: '', voortgang_percent: null, voortgang_tekst: '', mbps: null, temperatuur: null,
        schijven: [], waarschuwingen: [], locatie: null, locatie_tekst: '', kaart_url: '',
        afstand_km: null, afstand_tekst: '', richting: '', tijd: '', ontvangen: '',
        leeftijd_seconden: null, leeftijd_tekst: 'onbekend', leeftijd_grondslag: '', verouderd: true,
        gevonden: false, bron_naam: bron.naam, bron_adres: bron.adres, rechtstreeks: false,
        fout: '',
        reden: korteTekst(rij?.reden, 160) || 'geen bericht ontvangen van deze koffer',
      };
    }
    return regelVan(bericht, { ...opties, bronNaam: korteTekst(rij?.naam || bericht.machine, 60),
      bronAdres: bron.adres });
  });
}

// Eén bron ophalen. We proberen de kandidaat-adressen één voor één en houden de eerste die een
// herkenbaar antwoord geeft; een adres dat niet antwoordt mag geen tweede kans verspillen aan een
// adres dat wel werkt. Lukt geen enkel adres, dan komt dat als fout terug met de reden erbij.
async function haalBron(bron, { fetchFn = fetch, timeoutMs = 4000, nuMs = Date.now(),
  eigenLocatie = null, drempel = VEROUDERD_NA_SECONDEN } = {}) {
  const geprobeerd = [];
  for (const url of bron.urls) {
    let antwoord;
    try {
      antwoord = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      geprobeerd.push(`${url}: ${korteTekst(e?.message || e, 80)}`);
      continue;
    }
    if (!antwoord?.ok) {
      geprobeerd.push(`${url}: antwoord ${antwoord?.status ?? '?'}`);
      continue;
    }
    let data;
    try { data = await antwoord.json(); } catch {
      geprobeerd.push(`${url}: geen leesbaar JSON-antwoord`);
      continue;
    }
    const opties = { nuMs, eigenLocatie, drempel };
    if (isMeldpuntAntwoord(data)) {
      return { koffers: regelsUitMeldpunt(data, bron, opties), gebruikte_url: url, fout: '' };
    }
    if (data && typeof data === 'object' && (data.machine || data.activiteit || data.tijd)) {
      return { koffers: [regelVan(data, { ...opties, bronNaam: bron.naam, bronAdres: bron.adres,
        rechtstreeks: true })], gebruikte_url: url, fout: '' };
    }
    geprobeerd.push(`${url}: antwoord zonder kofferstand`);
  }
  return { koffers: [], gebruikte_url: '', fout: `${bron.adres} is niet te lezen (${geprobeerd.join(' · ')})` };
}

// Alle bronnen ophalen en er één lijst van maken. Een bron die niet antwoordt mag de andere niet
// tegenhouden: elke bron levert zijn eigen fout op, zodat één koffer in een verkeerd netwerk niet
// de hele tab leegmaakt.
async function haalKoffers(bronnenTekst, opties = {}) {
  const { bronnen, fouten } = parseBronnen(bronnenTekst);
  const alleFouten = [...fouten];
  const koffers = [];
  const bronBeeld = [];
  const uitkomsten = await Promise.all(bronnen.map(async (bron) => ({
    bron, uitkomst: await haalBron(bron, opties),
  })));
  for (const { bron, uitkomst } of uitkomsten) {
    if (uitkomst.fout) alleFouten.push(uitkomst.fout);
    bronBeeld.push({ naam: bron.naam, adres: bron.adres, url: uitkomst.gebruikte_url,
      koffers: uitkomst.koffers.length, fout: uitkomst.fout });
    koffers.push(...uitkomst.koffers);
  }
  // Wie niets meer meldt of verouderd is, staat bovenaan: dit is een dashboard voor storingen.
  koffers.sort((a, b) => (Number(b.verouderd) - Number(a.verouderd))
    || String(a.naam).localeCompare(String(b.naam), 'nl'));
  return { koffers, bronnen: bronBeeld, fouten: alleFouten, op: new Date(opties.nuMs ?? Date.now()).toISOString() };
}

// De eigen locatie uit de instellingen: {"naam":"Studio Hilversum","lat":52.23,"lon":5.17}.
// Onleesbaar of half ingevuld levert null op, zodat er geen afstand uit een half adres komt.
function eigenLocatieVan(tekst) {
  if (!tekst) return null;
  let ruw = tekst;
  if (typeof tekst === 'string') {
    try { ruw = JSON.parse(tekst); } catch { return null; }
  }
  if (!ruw || typeof ruw !== 'object') return null;
  const lat = Number(ruw.lat);
  const lon = Number(ruw.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return { naam: String(ruw.naam || '').trim(), adres: String(ruw.adres || '').trim(), lat, lon,
    coordinaten: `${lat.toFixed(4)}, ${lon.toFixed(4)}` };
}

module.exports = {
  AARDSTRAAL_KM,
  STANDAARD_KOFFERPOORT,
  STANDAARD_MELDPOINTPOORT,
  VEROUDERD_NA_SECONDEN,
  afstandKm,
  afstandTekst,
  bronUrls,
  duurTekst,
  eigenLocatieVan,
  gepushteRegels,
  haalBron,
  haalKoffers,
  kaartUrl,
  kofferAdres,
  kompasrichting,
  leeftijdVan,
  locatieTekst,
  locatieVan,
  parseBronnen,
  parseKofferUrl,
  regelVan,
  verser,
  voegSamen,
};
