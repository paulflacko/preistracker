// Live-Test: ruft die Worker-Logik mit echten Anfragen auf (AutoScout24, Travelpayouts)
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
  ['autoscout-gebraucht', '/cars?kind=used&make=Tesla&model=Model 3&fuel=E&pages=1'],
  ['autoscout-neu', '/cars?kind=new&make=Hyundai&model=Kona&fuel=E&pages=1'],
  ['autoscout-vw', '/cars?kind=used&make=VW&model=ID.3&pages=1'],
  ['autoscout-neu-2seiten', '/cars?kind=new&make=Tesla&model=Model Y&pages=2'],
  ['autoscout-filter', '/cars?kind=used&make=Hyundai&model=Ioniq 5&fuel=E&priceto=30000&kmto=80000&fregfrom=2022&zip=61169&zipr=100&pages=1'],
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
