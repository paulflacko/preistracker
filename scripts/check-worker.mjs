// Prüft nach der Einrichtung alle Quellen über den echten Worker und speichert das Ergebnis
// in data/setup-check.json (wird auch in der Zusammenfassung des Workflow-Laufs angezeigt).
import { writeFile, appendFile } from 'node:fs/promises';

const base = (process.argv[2] || process.env.WORKER_URL || '').replace(/\/$/, '');
if (!base) throw new Error('Worker-Adresse fehlt');
const next = new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 7);

const checks = [
  ['Worker erreichbar', '/'],
  ['Autos gebraucht (AutoScout24)', '/cars?kind=used&make=Tesla&model=Model 3&fuel=E&pages=1'],
  ['Autos neu (AutoScout24)', '/cars?kind=new&make=Hyundai&model=Kona&fuel=E&pages=1'],
  ['Flughafensuche', '/flights/airports?q=frankfurt'],
  ['Flugpreise FRA → BCN', `/flights/search?from=FRA&to=BCN&depart=${next}`],
  ['Flug-Kalender FRA → BCN', `/flights/calendar?from=FRA&to=BCN&month=${next}`],
  ['eBay neu', '/multi?q=rtx 5080&sources=ebay&cond=new'],
  ['eBay gebraucht', '/multi?q=rtx 3070&sources=ebay&cond=used'],
  ['Amazon (Keepa)', '/multi?q=rtx 5080&sources=amazon&cond=new'],
];

const results = [];
let caps = {};
for (const [name, path] of checks) {
  const t0 = Date.now();
  let status, count = null, note = '';
  try {
    const r = await fetch(base + path.replace(/ /g, '%20'), { headers: { Origin: 'https://paulflacko.github.io' } });
    status = r.status;
    const j = await r.json();
    if (path === '/') {
      caps = j;
      note = `eBay ${j.ebay ? 'an' : 'aus'} · Keepa ${j.keepa ? 'an' : 'aus'} · Flüge ${j.flights ? 'an' : 'aus'} · Aufzeichnung ${j.watch ? 'an' : 'aus'}`;
    } else if (j.error) note = j.error;
    else if (Array.isArray(j)) count = j.length;
    else if (j.listings) count = j.listings.length, (note = `${j.total} Angebote insgesamt`);
    else {
      const g = Object.values(j)[0] || {};
      count = g.items?.length ?? null;
      if (g.ok === false) note = g.error;
    }
  } catch (e) {
    status = 'Fehler';
    note = String(e.message || e);
  }
  const ok = status === 200 && !(/fehlt|nicht|Kein/i.test(note) && count == null) && (count == null || count > 0);
  results.push({ name, ok, status, count, note, ms: Date.now() - t0 });
}

await writeFile('data/setup-check.json', JSON.stringify({ date: new Date().toISOString(), worker: base, caps, results }, null, 2) + '\n');
const lines = ['', '| Prüfung | Ergebnis | Treffer | Hinweis |', '|---|---|---|---|', ...results.map((r) => `| ${r.name} | ${r.ok ? '✅' : '⚠️'} ${r.status} | ${r.count ?? '–'} | ${r.note || ''} |`)];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
