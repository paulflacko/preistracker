// Tägliche eigene Preisaufzeichnung (läuft in GitHub Actions)
// Liest data/tracked.json, holt den aktuellen Preis jeder Quelle, hängt ihn an
// data/history/<key>.json an und meldet erreichte Wunschpreise als GitHub-Issue.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const today = new Date().toISOString().slice(0, 10);

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

async function geizhalsPrice(id) {
  const r = await fetch('https://geizhals.de/api/gh0/price_history', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Origin: 'https://geizhals.de', Referer: `https://geizhals.de/?phist=${id}` },
    body: JSON.stringify({ id: [Number(id)], params: { days: 7, loc: 'de' } }),
  });
  if (!r.ok) throw new Error(`Geizhals ${r.status}`);
  const pts = ((await r.json()).response || []).filter((p) => p[1] != null);
  return pts.length ? pts[pts.length - 1][1] : null;
}

async function keepaPrice(asin) {
  if (!process.env.KEEPA_KEY) return null;
  const r = await fetch(`https://api.keepa.com/product?key=${process.env.KEEPA_KEY}&domain=3&asin=${asin}`);
  const p = ((await r.json()).products || [])[0];
  for (const idx of [0, 1]) {
    const a = p?.csv?.[idx];
    if (a && a.length >= 2 && a[a.length - 1] > 0) return a[a.length - 1] / 100;
  }
  return null;
}

async function shopPrice(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'de-DE,de;q=0.9' } });
  if (!r.ok) throw new Error(`Shop ${r.status}`);
  const html = await r.text();
  let best = null;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let d;
    try {
      d = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const stack = [d];
    while (stack.length) {
      const n = stack.pop();
      if (!n || typeof n !== 'object') continue;
      if (Array.isArray(n)) {
        stack.push(...n);
        continue;
      }
      const t = [].concat(n['@type'] || []);
      if (t.some((x) => /Offer/.test(x))) {
        const p = Number(n.price ?? n.lowPrice);
        if (p > 0 && (best == null || p < best)) best = p;
      }
      for (const v of Object.values(n)) if (v && typeof v === 'object') stack.push(v);
    }
  }
  if (best == null) {
    const meta = html.match(/<meta[^>]+(?:property|itemprop)="(?:product:price:amount|price)"[^>]+content="([\d.,]+)"/i);
    if (meta) best = Number(meta[1].replace(',', '.'));
  }
  return best;
}

// Flug: id = "VON|NACH|HINFLUG|RÜCKFLUG|DIREKT(0/1)|FLUGNUMMER"
async function flightPrice(id) {
  const token = process.env.TRAVELPAYOUTS_TOKEN;
  if (!token) return null;
  const [from, to, depart, ret, direct, flight] = id.split('|');
  // Vergangene Flüge nicht mehr abfragen
  if (depart.length === 10 ? depart < today : depart < today.slice(0, 7)) return null;
  const q = new URLSearchParams({
    origin: from,
    destination: to,
    departure_at: depart,
    sorting: 'price',
    direct: String(direct === '1'),
    currency: 'eur',
    limit: '100',
    one_way: String(!ret),
    unique: 'false',
    market: 'de',
    token,
  });
  if (ret) q.set('return_at', ret);
  const r = await fetch(`https://api.travelpayouts.com/aviasales/v3/prices_for_dates?${q}`);
  const j = await r.json();
  let list = j.data || [];
  if (flight) list = list.filter((f) => `${f.airline}${f.flight_number}`.toUpperCase() === flight.toUpperCase());
  const prices = list.map((f) => f.price).filter((p) => p > 0);
  return prices.length ? Math.min(...prices) : null;
}

// Auto-Suche: id = Suchparameter (make=…&model=…&kind=used|new&…). Läuft über den eigenen Worker.
// Liefert günstigsten Preis plus Median und Anzahl als Zusatzwerte.
async function carPrice(id) {
  const base = (process.env.WORKER_URL || '').replace(/\/$/, '');
  if (!base) return null;
  const r = await fetch(`${base}/cars?${id}&pages=3`);
  if (!r.ok) throw new Error(`Worker ${r.status}`);
  const j = await r.json();
  if (!j.stats) return null;
  return { price: j.stats.min, extra: [j.stats.median, j.total] };
}

// eBay-Angebot über den eigenen Worker (offizielle eBay-API)
async function ebayPrice(id) {
  const base = (process.env.WORKER_URL || '').replace(/\/$/, '');
  if (!base) return null;
  const r = await fetch(`${base}/ebay/item?id=${encodeURIComponent(id)}`);
  if (!r.ok) return null;
  const j = await r.json();
  return j.available === false ? null : j.price;
}

async function openIssue(title, body) {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) return console.log('(kein Issue, lokal)', title);
  const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'preistracker' },
    body: JSON.stringify({ title, body, labels: ['preisalarm'] }),
  });
  console.log('Issue', r.status, title);
}

const tracked = await readJson('data/tracked.json', []);
const alerts = await readJson('data/alerts.json', {});
await mkdir('data/history', { recursive: true });
const summary = [];

for (const item of tracked) {
  let price = null;
  let extra = [];
  try {
    if (item.source === 'car') {
      const c = await carPrice(item.id);
      if (c) ({ price, extra } = c);
    }
    if (item.source === 'geizhals') price = await geizhalsPrice(item.id);
    else if (item.source === 'amazon') price = await keepaPrice(item.id);
    else if (item.source === 'shop') price = await shopPrice(item.id);
    else if (item.source === 'flight') price = await flightPrice(item.id);
    else if (item.source === 'ebay') price = await ebayPrice(item.id);
  } catch (e) {
    console.log(`Fehler bei ${item.name}: ${e.message}`);
  }
  if (price == null) {
    summary.push({ key: item.key, name: item.name, price: null });
    continue;
  }
  const file = `data/history/${item.key}.json`;
  const hist = await readJson(file, { key: item.key, name: item.name, source: item.source, points: [] });
  hist.name = item.name;
  const last = hist.points[hist.points.length - 1];
  // Punkt: [Datum, Preis, ...Zusatzwerte] – bei Autos [Datum, günstigstes, Median, Anzahl]
  if (last && last[0] === today) hist.points[hist.points.length - 1] = [today, Math.min(last[1], price), ...extra];
  else hist.points.push([today, price, ...extra]);
  await writeFile(file, JSON.stringify(hist) + '\n');
  summary.push({ key: item.key, name: item.name, price });

  // Preisalarm: nur einmal melden, bis der Preis wieder über den Wunschpreis steigt
  if (item.target && price <= item.target) {
    if (!alerts[item.key]) {
      await openIssue(
        `Preisalarm: ${item.name} für ${price.toFixed(2).replace('.', ',')} €`,
        `**${item.name}** kostet jetzt **${price.toFixed(2).replace('.', ',')} €** (Wunschpreis: ${item.target} €).\n\nQuelle: ${item.source}, ID: ${item.id}\nAufgezeichnet am ${today}.`
      );
      alerts[item.key] = today;
    }
  } else if (alerts[item.key]) {
    delete alerts[item.key];
  }
}

await writeFile('data/alerts.json', JSON.stringify(alerts, null, 2) + '\n');
await writeFile('data/latest.json', JSON.stringify({ date: today, items: summary }, null, 2) + '\n');
console.table(summary);
