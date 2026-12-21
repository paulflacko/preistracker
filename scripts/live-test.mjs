// Live-Test: ruft die Worker-Logik mit echten Anfragen auf (nur Geizhals, AutoScout24, Travelpayouts)
// und speichert Ergebnisse plus Roh-HTML zur Fehlersuche unter test-results/.
import { writeFile, mkdir } from 'node:fs/promises';
import worker from '../worker/worker.js';

globalThis.caches = { default: { match: async () => null, put: async () => {} } };
await mkdir('test-results/raw', { recursive: true });

// Roh-Antworten mitschneiden, damit die Auslese-Logik an echten Seiten geprüft werden kann
const realFetch = globalThis.fetch;
let n = 0;
globalThis.fetch = async (input, init) => {
  const r = await realFetch(input, init);
  const url = String(input.url || input);
  const body = await r.clone().text();
  const name = `${String(++n).padStart(2, '0')}-${new URL(url).hostname.replace(/^www\./, '')}`;
  await writeFile(`test-results/raw/${name}.txt`, `URL: ${url}\nSTATUS: ${r.status}\n\n` + body.slice(0, 1_500_000));
  return r;
};

const env = { ALLOWED_ORIGIN: 'https://paulflacko.github.io' };
const cases = [
  ['geizhals-suche', '/search?q=rtx 5080 gaming oc'],
  ['geizhals-varianten', '/variants?id=186706'],
  ['geizhals-produkt', '/product?id=3381774'],
  ['geizhals-verlauf', '/history?id=3381774&days=90'],
  ['multi-geizhals', '/multi?q=rx 9070 xt&sources=geizhals&cond=new'],
  ['autoscout-gebraucht', '/cars?kind=used&make=Tesla&model=Model 3&fuel=E&pages=1'],
  ['autoscout-neu', '/cars?kind=new&make=Hyundai&model=Kona&fuel=E&pages=1'],
  ['autoscout-vw', '/cars?kind=used&make=VW&model=ID.3&pages=1'],
  ['flughaefen', '/flights/airports?q=frankfurt'],
];
const summary = [];
for (const [name, path] of cases) {
  const t0 = Date.now();
  try {
    const res = await worker.fetch(new Request('https://test.local' + path.replace(/ /g, '%20')), env, { waitUntil() {} });
    const data = await res.json();
    await writeFile(`test-results/${name}.json`, JSON.stringify(data, null, 2));
    const count = Array.isArray(data) ? data.length : data.listings?.length ?? data.offers?.length ?? Object.values(data).reduce((s, v) => s + (v?.items?.length || 0), 0);
    summary.push({ name, status: res.status, count, ms: Date.now() - t0, error: data.error || '' });
  } catch (e) {
    summary.push({ name, status: 'EXC', count: 0, ms: Date.now() - t0, error: String(e) });
  }
}
await writeFile('test-results/summary.json', JSON.stringify(summary, null, 2));
console.table(summary);
