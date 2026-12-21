/* Preistracker – Oberfläche (läuft komplett im Browser, Daten kommen über den eigenen Worker) */
'use strict';

const C = window.PT_CONFIG || {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const app = $('#app');
const COLORS = ['#0f766e', '#d97706', '#7c3aed', '#dc2626', '#2563eb', '#db2777'];
let charts = [];

// ---------- Speicher ----------
const store = {
  get(k, d) {
    try {
      const v = JSON.parse(localStorage.getItem('pt.' + k));
      return v ?? d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('pt.' + k, JSON.stringify(v));
    } catch {
      /* z. B. privater Modus */
    }
  },
};
const getWatch = () => store.get('watch', []);
const setWatch = (w) => {
  store.set('watch', w);
  updateBadges();
};
const metaGet = (key) => store.get('meta', {})[key];
const metaSet = (key, m) => {
  const all = store.get('meta', {});
  all[key] = { ...(all[key] || {}), ...m };
  store.set('meta', all);
};

// ---------- Format ----------
const fmt = (n) => (n == null || Number.isNaN(n) ? '–' : Number(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));
const fdate = (ts) => new Date(ts).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
const fdt = (s) =>
  s ? new Date(s).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (a, b) => (a && b ? ((a / b - 1) * 100).toFixed(0) : null);

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

const spinner = () => '<div class="spinner" aria-label="Lädt"></div>';
const errorBox = (e) => `<div class="card notice"><b>Das hat nicht geklappt.</b><br><span class="muted">${esc(e.message || e)}</span></div>`;

// ---------- Worker-Zugriff ----------
const workerUrl = () => (store.get('workerUrl', '') || C.WORKER_URL || '').replace(/\/$/, '');

async function api(path, params = {}, opts = {}) {
  const base = workerUrl();
  if (!base || base.includes('DEIN-NAME')) throw new Error('Die Worker-Adresse fehlt noch. Trage sie unter ⚙︎ Einstellungen ein.');
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();
  const r = await fetch(`${base}${path}${qs ? '?' + qs : ''}`, opts);
  let j;
  try {
    j = await r.json();
  } catch {
    throw new Error(`Worker antwortet nicht verständlich (${r.status})`);
  }
  if (!r.ok) throw new Error(j.error || `Fehler ${r.status}`);
  return j;
}

let capsPromise = null;
const getCaps = () =>
  (capsPromise ??= api('/').catch((e) => {
    capsPromise = null; // Fehler nicht merken, beim nächsten Mal neu versuchen
    return { ok: false, error: e.message };
  }));

async function ownHistory(key) {
  if (!C.REPO) return [];
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${C.REPO}/${C.BRANCH || 'main'}/data/history/${key}.json`, { cache: 'no-cache' });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.points || []).map(([d, ...rest]) => [Date.parse(d + 'T12:00:00Z'), ...rest]);
  } catch {
    return [];
  }
}

// ---------- Routing ----------
function route() {
  charts.forEach((c) => c.destroy());
  charts = [];
  const h = location.hash.replace(/^#\/?/, '') || 'suche';
  const [path, qs] = h.split('?');
  const params = new URLSearchParams(qs || '');
  const parts = path.split('/');
  $$('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === parts[0] || (parts[0] === 'p' && a.dataset.tab === 'suche')));
  window.scrollTo(0, 0);
  const views = {
    suche: () => viewSearch(params),
    v: () => viewVariants(parts[1], params),
    p: () => viewProduct(decodeURIComponent(parts[1] || '')),
    fluege: () => viewFlights(params),
    autos: () => viewCars(params),
    merkliste: () => viewWatch(),
    vergleich: () => viewCompare(),
    einstellungen: () => viewSettings(),
  };
  (views[parts[0]] || views.suche)();
}
window.addEventListener('hashchange', route);

// ---------- Suche ----------
const PRODUCT_SOURCES = [
  ['geizhals', 'Geizhals', 'hunderte Shops inkl. Amazon, MediaMarkt, Alternate · Verlauf bis 5 Jahre', null],
  ['amazon', 'Amazon (Keepa)', 'Amazon-Preisverlauf · eigener Keepa-Schlüssel', 'keepa'],
  ['ebay', 'eBay', 'Sofort-Kaufen-Angebote, neu und gebraucht · offizielle eBay-API', 'ebay'],
];
const CONDS = [
  ['new', 'Neu'],
  ['used', 'Gebraucht'],
  ['all', 'Beides'],
];
const SRC_LABEL = { geizhals: 'Geizhals', amazon: 'Amazon', ebay: 'eBay', shop: 'Shop', flight: 'Flug', car: 'Autosuche' };

async function viewSearch(params) {
  const mode = params.get('mode') || store.get('mode', 'products');
  const q = params.get('q') || '';
  store.set('mode', mode);
  const caps = await getCaps();
  let sources = store.get('sources', ['geizhals']);
  const cond = store.get('cond', 'new');
  const available = (cap) => !cap || caps[cap] === true;
  app.innerHTML = `
    <section class="card">
      <div class="seg" role="tablist">
        <button data-mode="products" class="${mode === 'products' ? 'on' : ''}">Produktsuche</button>
        <button data-mode="shop" class="${mode === 'shop' ? 'on' : ''}">Shop-Link</button>
      </div>
      <form class="search" id="sf">
        <input id="q" type="search" placeholder="${mode === 'shop' ? 'Link zur Produktseite eines Shops einfügen' : 'Produkt suchen, z. B. RTX 5080 Gaming OC'}" value="${esc(q)}" autocomplete="off" enterkeyhint="search">
        <button class="btn primary">Suchen</button>
      </form>
      ${
        mode === 'products'
          ? `<div class="row" style="margin-top:12px">
              <span class="small muted">Quellen:</span>
              ${PRODUCT_SOURCES.map(
                ([k, l, d, cap]) =>
                  `<button type="button" class="chip ${sources.includes(k) ? 'on' : ''}" data-src="${k}" title="${esc(d)}" ${available(cap) ? '' : 'disabled'}>${sources.includes(k) ? '✓ ' : ''}${l}${available(cap) ? '' : ' (nicht eingerichtet)'}</button>`
              ).join('')}
            </div>
            <div class="row" style="margin-top:8px">
              <span class="small muted">Zustand:</span>
              <div class="seg">${CONDS.map(([k, l]) => `<button type="button" data-cond="${k}" class="${k === cond ? 'on' : ''}">${l}</button>`).join('')}</div>
              ${cond !== 'new' && sources.every((s) => s !== 'ebay') ? '<span class="small warn">Gebrauchtangebote kommen nur von eBay.</span>' : ''}
            </div>`
          : '<p class="muted small" style="margin:10px 0 0">Funktioniert bei Shops, die ihren Preis maschinenlesbar angeben (die meisten großen Shops). Der Verlauf entsteht durch die tägliche Aufzeichnung.</p>'
      }
    </section>
    <section id="res"></section>`;
  const go = (extra = {}) => {
    const v = ($('#q')?.value || q).trim();
    const p = new URLSearchParams({ mode, ...extra });
    if (v) p.set('q', v);
    const h = '#/suche?' + p;
    if (location.hash === h) route();
    else location.hash = h;
  };
  $$('[data-mode]').forEach((b) => (b.onclick = () => (location.hash = `#/suche?mode=${b.dataset.mode}`)));
  $$('[data-src]').forEach(
    (b) =>
      (b.onclick = () => {
        sources = sources.includes(b.dataset.src) ? sources.filter((s) => s !== b.dataset.src) : [...sources, b.dataset.src];
        if (!sources.length) return toast('Mindestens eine Quelle muss an sein.');
        store.set('sources', sources);
        go();
      })
  );
  $$('[data-cond]').forEach(
    (b) =>
      (b.onclick = () => {
        store.set('cond', b.dataset.cond);
        go();
      })
  );
  $('#sf').onsubmit = (e) => {
    e.preventDefault();
    if ($('#q').value.trim()) go();
  };
  if (!q) return showRecent();
  if (mode === 'shop') return runShop(q);
  const usable = sources.filter((s) => available(PRODUCT_SOURCES.find(([k]) => k === s)?.[3]));
  runSearch(q, usable.length ? usable : ['geizhals'], cond);
}

function showRecent() {
  const w = getWatch().filter((x) => !['flight', 'car'].includes(x.source)).slice(0, 6);
  if (!w.length) {
    $('#res').innerHTML = `<div class="empty">Such ein Produkt, um seinen Preisverlauf zu sehen.</div>`;
    return;
  }
  $('#res').innerHTML = `<h2>Aus deiner Merkliste</h2><div class="results">${w.map(itemCard).join('')}</div>`;
  bindItems();
}

function itemKey(p) {
  if (p.key) return p.key;
  if (p.type === 'amazon') return `k-${p.id}`;
  if (p.type === 'ebay') return `e-${hash(p.id)}`;
  return `g-${p.id}`;
}

function itemCard(p) {
  const key = itemKey(p);
  const href = p.type === 'v' ? `#/v/${p.id}?n=${encodeURIComponent(p.name)}` : `#/p/${key}`;
  const source = p.source || (p.type === 'amazon' ? 'amazon' : p.type === 'ebay' ? 'ebay' : 'geizhals');
  const meta = { name: p.name, img: p.img, source, id: p.id, url: p.url };
  return `<button class="item" data-href="${href}" data-key="${esc(key)}" data-meta="${esc(JSON.stringify(meta))}">
    ${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="thumb"></div>'}
    <div class="grow">
      <div class="name">${esc(p.name)}</div>
      <div class="row" style="margin-top:4px;gap:6px">
        <span class="price">${p.price != null ? (p.type === 'v' ? 'ab ' : '') + fmt(p.price) : p.last != null ? fmt(p.last) : ''}</span>
        ${p.shipping ? `<span class="muted small">+ ${fmt(p.shipping)} Versand</span>` : ''}
        ${p.type === 'v' ? '<span class="tag">Varianten</span>' : ''}
        ${p.condition === 'used' ? `<span class="tag used">${esc(p.conditionText || 'Gebraucht')}</span>` : ''}
        ${p.offers ? `<span class="muted small">${p.offers} Angebote</span>` : ''}
      </div>
    </div>
  </button>`;
}

function bindItems() {
  $$('.item[data-href]').forEach(
    (b) =>
      (b.onclick = () => {
        if (!b.dataset.href.startsWith('#/v/')) metaSet(b.dataset.key, JSON.parse(b.dataset.meta));
        location.hash = b.dataset.href;
      })
  );
}

async function runShop(q) {
  const res = $('#res');
  res.innerHTML = spinner();
  try {
    if (!/^https?:\/\//i.test(q)) throw new Error('Bitte einen vollständigen Link einfügen (beginnt mit https://).');
    const p = await api('/shop', { url: q });
    const key = 'u-' + hash(q);
    metaSet(key, { source: 'shop', id: q, name: p.name || q, img: null });
    res.innerHTML = `<div class="results">${itemCard({ key, name: p.name || q, price: p.price, source: 'shop', id: q })}</div>
      ${p.price == null ? '<p class="muted small">Auf dieser Seite wurde kein Preis gefunden. Manche Shops blockieren automatische Abfragen oder laden den Preis erst nachträglich.</p>' : ''}`;
    bindItems();
  } catch (e) {
    res.innerHTML = errorBox(e);
  }
}

async function runSearch(q, sources, cond) {
  const res = $('#res');
  res.innerHTML = spinner();
  try {
    const data = await api('/multi', { q, sources: sources.join(','), cond });
    const groups = sources.map((s) => [s, data[s] || { ok: false, error: 'keine Antwort', items: [] }]);
    const total = groups.reduce((n, [, g]) => n + g.items.length, 0);
    const cheapest = groups.flatMap(([, g]) => g.items).filter((x) => x.price != null && x.type !== 'v').sort((a, b) => a.price - b.price)[0];
    res.innerHTML =
      (cheapest && groups.length > 1
        ? `<div class="card row"><span class="muted small">Günstigstes über alle Quellen:</span> <b>${fmt(cheapest.price)}</b> <span class="tag">${SRC_LABEL[cheapest.source]}</span> <span class="small grow">${esc(cheapest.name)}</span></div>`
        : '') +
      groups
        .map(
          ([s, g]) => `<section style="margin-bottom:18px">
          <h2>${SRC_LABEL[s]} <span class="muted small">${g.ok ? `${g.items.length} Treffer` : ''}</span></h2>
          ${
            !g.ok
              ? `<div class="card notice small">${esc(g.error)}</div>`
              : g.items.length
                ? `<div class="results">${g.items.map(itemCard).join('')}</div>`
                : `<p class="muted small">Keine Treffer${s !== 'ebay' && cond === 'used' ? ' (diese Quelle hat nur Neuware)' : ''}.</p>`
          }
        </section>`
        )
        .join('') +
      (total ? '' : `<div class="empty">Keine Treffer für „${esc(q)}“.</div>`);
    bindItems();
  } catch (e) {
    res.innerHTML = errorBox(e);
  }
}

async function viewVariants(id, params) {
  app.innerHTML = `<section class="card"><a href="javascript:history.back()">← zurück</a><h1>${esc(params.get('n') || 'Varianten')}</h1></section><section id="res">${spinner()}</section>`;
  try {
    const list = await api('/variants', { id });
    $('#res').innerHTML = `<div class="results">${list.map(itemCard).join('')}</div>`;
    bindItems();
  } catch (e) {
    $('#res').innerHTML = errorBox(e);
  }
}

// ---------- Produktdaten laden ----------
async function loadProduct(key) {
  const src = key[0];
  const id = key.slice(2);
  const meta = metaGet(key) || {};
  const own = ownHistory(key);
  if (src === 'g') {
    const [p, h] = await Promise.all([api('/product', { id }), api('/history', { id, days: 1825 }).catch(() => [])]);
    const current = p.offers[0]?.price ?? h[h.length - 1]?.[1] ?? null;
    return { key, source: 'geizhals', id, name: p.name, img: p.img, url: p.url, offers: p.offers, current, series: [{ label: 'Bestpreis (Geizhals)', data: h, stepped: true }], own: await own };
  }
  if (src === 'k') {
    const p = await api('/keepa/product', { asin: id });
    const last = (s) => s[s.length - 1]?.[1];
    return {
      key, source: 'amazon', id, name: p.name, img: p.img, url: p.url, offers: [],
      current: last(p.amazon) ?? last(p.marketplace) ?? null,
      series: [
        { label: 'Amazon', data: p.amazon, stepped: true },
        { label: 'Drittanbieter neu', data: p.marketplace, stepped: true },
      ].filter((s) => s.data.length),
      own: await own,
    };
  }
  if (src === 'e') {
    if (!meta.id) throw new Error('Unbekanntes eBay-Angebot. Bitte über die Suche neu öffnen.');
    const p = await api('/ebay/item', { id: meta.id });
    return {
      key, source: 'ebay', id: meta.id, name: p.name, img: p.img, url: p.url, offers: [], current: p.available === false ? null : p.price,
      ebay: p, series: [], own: await own,
    };
  }
  if (src === 'u') {
    if (!meta.id) throw new Error('Unbekannter Shop-Link. Bitte über die Suche neu öffnen.');
    const p = await api('/shop', { url: meta.id }).catch(() => ({}));
    return { key, source: 'shop', id: meta.id, name: p.name || meta.name, img: null, url: meta.id, offers: [], current: p.price ?? null, series: [], own: await own };
  }
  if (src === 'f') {
    if (!meta.id) throw new Error('Unbekannte Flugverbindung. Bitte über „Flüge“ neu suchen.');
    const fp = flightParamsFromId(meta.id);
    const list = await api('/flights/search', fp).catch(() => []);
    return {
      key, source: 'flight', id: meta.id, name: meta.name, img: null,
      url: `#/fluege?${new URLSearchParams(fp)}`, offers: [], flights: list,
      current: list.length ? Math.min(...list.map((f) => f.price)) : null, series: [], own: await own,
    };
  }
  if (src === 'a') {
    if (!meta.id) throw new Error('Unbekannte Autosuche. Bitte über „Autos“ neu suchen.');
    const r = await api('/cars', { ...Object.fromEntries(new URLSearchParams(meta.id)), pages: 3 });
    const o = await own;
    return {
      key, source: 'car', id: meta.id, name: meta.name, img: null, url: `#/autos?${meta.id}`, offers: [], cars: r,
      current: r.stats?.min ?? null, series: [],
      own: o.map((p) => [p[0], p[1]]),
      extraSeries: o.some((p) => p[2] != null) ? [{ label: 'Median', data: o.filter((p) => p[2] != null).map((p) => [p[0], p[2]]), points: true, color: '#7c3aed' }] : [],
    };
  }
  throw new Error('Unbekanntes Produkt');
}

function inRange(data, days) {
  if (!days) return data;
  const from = Date.now() - days * 864e5;
  const out = data.filter((p) => p[0] >= from);
  // letzten Punkt vor dem Zeitraum als Startwert übernehmen, damit die Treppenlinie vollständig ist
  const before = data.filter((p) => p[0] < from).pop();
  return before ? [[from, before[1]], ...out] : out;
}

function stats(data) {
  if (!data.length) return null;
  let min = data[0], max = data[0], sum = 0;
  for (const p of data) {
    if (p[1] < min[1]) min = p;
    if (p[1] > max[1]) max = p;
    sum += p[1];
  }
  return { min, max, avg: sum / data.length, first: data[0][1], last: data[data.length - 1][1] };
}

function drawChart(canvas, sets, { target = null, relative = false } = {}) {
  if (!window.Chart) {
    canvas.parentElement.innerHTML = '<p class="muted">Diagramm-Bibliothek konnte nicht geladen werden.</p>';
    return;
  }
  const datasets = sets.map((s, i) => {
    const base = relative && s.data.length ? s.data[0][1] : null;
    return {
      label: s.label,
      data: s.data.map(([x, y]) => ({ x, y: base ? (y / base - 1) * 100 : y })),
      stepped: s.stepped ? 'before' : false,
      borderColor: s.color || COLORS[i % COLORS.length],
      backgroundColor: s.color || COLORS[i % COLORS.length],
      pointRadius: s.points || s.data.length < 40 ? 3 : 0,
      borderWidth: 2,
      showLine: !s.points,
    };
  });
  const allX = datasets.flatMap((d) => d.data.map((p) => p.x));
  if (target && allX.length && !relative) {
    datasets.push({
      label: 'Wunschpreis',
      data: [{ x: Math.min(...allX), y: target }, { x: Math.max(...allX), y: target }],
      borderColor: '#16a34a', borderDash: [6, 5], borderWidth: 1.5, pointRadius: 0,
    });
  }
  const unit = relative ? ' %' : ' €';
  charts.push(
    new Chart(canvas, {
      type: 'line',
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        parsing: false,
        animation: false,
        interaction: { mode: 'nearest', intersect: false, axis: 'x' },
        scales: {
          x: { type: 'linear', ticks: { callback: (v) => fdate(v), maxTicksLimit: 7 } },
          y: { ticks: { callback: (v) => v.toLocaleString('de-DE') + unit } },
        },
        plugins: {
          legend: { display: datasets.length > 1, labels: { boxWidth: 12 } },
          tooltip: {
            callbacks: {
              title: (items) => fdate(items[0].parsed.x),
              label: (it) => `${it.dataset.label}: ${relative ? it.parsed.y.toFixed(1) + ' %' : fmt(it.parsed.y)}`,
            },
          },
        },
      },
    })
  );
}

function statsHtml(st, current) {
  if (!st) return '<p class="muted">Noch kein Verlauf vorhanden. Mit „Täglich aufzeichnen“ entsteht ab heute ein eigener Verlauf.</p>';
  const cur = current ?? st.last;
  const toMin = pct(cur, st.min[1]);
  let verdict = '';
  if (cur <= st.min[1] * 1.02) verdict = '<span class="good">Tiefstpreis im Zeitraum</span>';
  else if (cur <= st.avg) verdict = '<span class="good">unter dem Durchschnitt</span>';
  else if (cur >= st.max[1] * 0.98) verdict = '<span class="bad">nahe am Höchstpreis</span>';
  else verdict = '<span class="warn">über dem Durchschnitt</span>';
  return `<div class="stats">
    <div class="stat"><div class="l">Aktuell</div><div class="v">${fmt(cur)}</div><div class="l">${verdict}</div></div>
    <div class="stat"><div class="l">Tiefstpreis</div><div class="v good">${fmt(st.min[1])}</div><div class="l">${fdate(st.min[0])}${toMin > 0 ? ` · aktuell +${toMin} %` : ''}</div></div>
    <div class="stat"><div class="l">Durchschnitt</div><div class="v">${fmt(st.avg)}</div><div class="l">im Zeitraum</div></div>
    <div class="stat"><div class="l">Höchstpreis</div><div class="v bad">${fmt(st.max[1])}</div><div class="l">${fdate(st.max[0])}</div></div>
    <div class="stat"><div class="l">Veränderung</div><div class="v">${pct(cur, st.first) > 0 ? '+' : ''}${pct(cur, st.first) ?? '–'} %</div><div class="l">seit Beginn des Zeitraums</div></div>
  </div>`;
}

// ---------- Produktansicht ----------
const RANGES = [
  [30, '30 T'],
  [90, '3 M'],
  [180, '6 M'],
  [365, '1 J'],
  [0, 'Alles'],
];

async function viewProduct(key) {
  app.innerHTML = spinner();
  let p;
  try {
    p = await loadProduct(key);
  } catch (e) {
    app.innerHTML = `<a href="javascript:history.back()">← zurück</a>` + errorBox(e);
    return;
  }
  metaSet(key, { name: p.name, img: p.img, source: p.source, id: p.id });
  const caps = await getCaps();
  let range = store.get('range', 365);
  const w = () => getWatch().find((x) => x.key === key);
  const inCompare = () => store.get('compare', []).includes(key);

  const sourceLabel = { geizhals: 'Geizhals', amazon: 'Amazon (Keepa)', ebay: 'eBay', shop: 'Shop', flight: 'Flug', car: 'Autosuche' }[p.source];
  app.innerHTML = `
    <section class="card">
      <a href="javascript:history.back()">← zurück</a>
      <div class="row" style="margin-top:10px;align-items:flex-start">
        ${p.img ? `<img class="thumb" src="${esc(p.img)}" alt="" referrerpolicy="no-referrer" style="width:96px;height:96px">` : ''}
        <div class="grow">
          <span class="tag">${sourceLabel}</span>
          <h1>${esc(p.name)}</h1>
          <div class="row"><span class="price" style="font-size:24px">${fmt(p.current)}</span>
          ${p.url ? `<a class="small" href="${esc(p.url)}" ${p.url.startsWith('#') ? '' : 'target="_blank" rel="noopener"'}>${p.source === 'flight' ? 'Flüge ansehen' : p.source === 'car' ? 'Suche ansehen' : 'Zur Quelle ↗'}</a>` : ''}</div>
        </div>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="bWatch"></button>
        <button class="btn" id="bCmp"></button>
        <label class="row small">Wunschpreis <input class="target" id="tgt" type="number" inputmode="decimal" step="0.01" placeholder="€"></label>
        <button class="btn" id="bRec" ${caps.watch ? '' : 'disabled title="Aufzeichnung ist im Worker nicht eingerichtet"'}></button>
      </div>
    </section>
    <section class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Preisverlauf</h2>
        <div class="seg" id="ranges">${RANGES.map(([d, l]) => `<button data-d="${d}">${l}</button>`).join('')}</div>
      </div>
      <div id="st" style="margin:14px 0"></div>
      <div class="chartbox"><canvas id="ch"></canvas></div>
      ${p.own.length ? `<p class="muted small">Grün gepunktet: deine eigene tägliche Aufzeichnung (${p.own.length} Tage).</p>` : ''}
    </section>
    ${offersHtml(p)}`;

  const render = () => {
    charts.forEach((c) => c.destroy());
    charts = [];
    $$('#ranges button').forEach((b) => b.classList.toggle('on', Number(b.dataset.d) === range));
    const sets = p.series.map((s) => ({ ...s, data: inRange(s.data, range) }));
    const own = inRange(p.own, range);
    if (own.length) sets.push({ label: p.source === 'car' ? 'Günstigstes Angebot' : 'Eigene Aufzeichnung', data: own, points: true, color: '#16a34a' });
    for (const x of p.extraSeries || []) sets.push({ ...x, data: inRange(x.data, range) });
    const main = sets.find((s) => s.data.length && !s.points) || sets.find((s) => s.data.length);
    $('#st').innerHTML = statsHtml(main ? stats(main.data) : null, p.current);
    if (sets.some((s) => s.data.length)) drawChart($('#ch'), sets, { target: w()?.target });
    else $('#ch').parentElement.style.display = 'none';
  };
  $$('#ranges button').forEach(
    (b) =>
      (b.onclick = () => {
        range = Number(b.dataset.d);
        store.set('range', range);
        render();
      })
  );

  const paint = () => {
    const it = w();
    $('#bWatch').textContent = it ? '★ In der Merkliste' : '☆ Merken';
    $('#bWatch').classList.toggle('on', !!it);
    $('#bCmp').textContent = inCompare() ? '✓ Im Vergleich' : '+ Vergleich';
    $('#bCmp').classList.toggle('on', inCompare());
    $('#bRec').textContent = it?.recorded ? '● Wird täglich aufgezeichnet' : '○ Täglich aufzeichnen';
    $('#bRec').classList.toggle('on', !!it?.recorded);
    $('#tgt').value = it?.target ?? '';
  };
  const entry = () => ({ key, source: p.source, id: p.id, name: p.name, img: p.img, last: p.current, lastAt: Date.now() });

  $('#bWatch').onclick = () => {
    let list = getWatch();
    if (w()) {
      if (w().recorded) return toast('Erst die tägliche Aufzeichnung beenden.');
      list = list.filter((x) => x.key !== key);
    } else list.push({ ...entry(), target: null, recorded: false });
    setWatch(list);
    paint();
  };
  $('#bCmp').onclick = () => {
    let c = store.get('compare', []);
    if (c.includes(key)) c = c.filter((k) => k !== key);
    else if (c.length >= 6) return toast('Höchstens 6 Produkte im Vergleich.');
    else c.push(key);
    store.set('compare', c);
    paint();
    updateBadges();
  };
  $('#tgt').onchange = async () => {
    const v = $('#tgt').value ? Number($('#tgt').value) : null;
    let list = getWatch();
    if (!w()) list.push({ ...entry(), target: v, recorded: false });
    else list = list.map((x) => (x.key === key ? { ...x, target: v } : x));
    setWatch(list);
    paint();
    render();
    if (w().recorded) await serverWatch('add', w()).catch((e) => toast(e.message));
    toast(v ? `Preisalarm bei ${fmt(v)} gesetzt` : 'Preisalarm entfernt');
  };
  $('#bRec').onclick = async () => {
    let it = w();
    const turnOn = !it?.recorded;
    if (!it) {
      setWatch([...getWatch(), { ...entry(), target: null, recorded: false }]);
      it = w();
    }
    $('#bRec').disabled = true;
    try {
      await serverWatch(turnOn ? 'add' : 'remove', it);
      setWatch(getWatch().map((x) => (x.key === key ? { ...x, recorded: turnOn } : x)));
      toast(turnOn ? 'Wird ab morgen früh täglich aufgezeichnet' : 'Aufzeichnung beendet (bisherige Daten bleiben)');
    } catch (e) {
      toast(e.message, 4000);
    }
    $('#bRec').disabled = false;
    paint();
  };
  paint();
  render();
  bindCarTracking();
}

function offersHtml(p) {
  if (p.source === 'flight' && p.flights?.length) {
    return `<section class="card"><h2>Aktuelle Flüge</h2>${flightTable(p.flights.slice(0, 15))}</section>`;
  }
  if (p.source === 'ebay' && p.ebay)
    return `<section class="card"><h2>eBay-Angebot</h2><p>${esc(p.ebay.conditionText || (p.ebay.condition === 'used' ? 'Gebraucht' : 'Neu'))}${p.ebay.seller ? ' · Verkäufer ' + esc(p.ebay.seller) : ''}${p.ebay.shipping ? ' · Versand ' + fmt(p.ebay.shipping) : ''}${p.ebay.available === false ? ' · <span class="bad">nicht mehr verfügbar</span>' : ''}</p>
      <p class="muted small">Einzelangebote haben keinen Verlauf bei eBay. Mit „Täglich aufzeichnen“ entsteht ein eigener.</p></section>`;
  if (p.source === 'car' && p.cars) return `<section class="card"><h2>Günstigste Angebote</h2>${carTable(p.cars.listings.slice(0, 20))}</section>`;
  if (!p.offers?.length) return '';
  return `<section class="card"><h2>Angebote (${p.offers.length})</h2>
    <table><thead><tr><th>Shop</th><th class="num">Preis</th><th></th></tr></thead><tbody>
    ${p.offers
      .map(
        (o) => `<tr class="${/amazon/i.test(o.merchant + o.shop) ? 'amazon' : ''}"><td>${esc(o.shop)}</td><td class="num"><b>${fmt(o.price)}</b></td>
        <td class="num"><a href="${esc(o.link)}" target="_blank" rel="noopener">zum Shop ↗</a></td></tr>`
      )
      .join('')}
    </tbody></table><p class="muted small">Preise ohne Versand, laut Geizhals. Händlerpreise können sich inzwischen geändert haben.</p></section>`;
}

async function serverWatch(action, item) {
  const key = store.get('appKey', '');
  if (!key) throw new Error('Bitte zuerst unter ⚙︎ Einstellungen den App-Schlüssel eintragen.');
  return api('/watch', {}, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Key': key },
    body: JSON.stringify({ action, item: { key: item.key, source: item.source, id: item.id, name: item.name, target: item.target } }),
  });
}

// ---------- Merkliste & Preisalarm ----------
async function currentPrice(it) {
  if (it.source === 'geizhals') {
    const h = await api('/history', { id: it.id, days: 7 });
    return h[h.length - 1]?.[1] ?? null;
  }
  if (it.source === 'amazon') {
    const p = await api('/keepa/product', { asin: it.id });
    return p.amazon[p.amazon.length - 1]?.[1] ?? p.marketplace[p.marketplace.length - 1]?.[1] ?? null;
  }
  if (it.source === 'shop') return (await api('/shop', { url: it.id })).price ?? null;
  if (it.source === 'ebay') {
    const p = await api('/ebay/item', { id: it.id });
    return p.available === false ? null : p.price;
  }
  if (it.source === 'car') {
    const r = await api('/cars', { ...Object.fromEntries(new URLSearchParams(it.id)), pages: 1 });
    return r.stats?.min ?? null;
  }
  if (it.source === 'flight') {
    const l = await api('/flights/search', flightParamsFromId(it.id));
    return l.length ? Math.min(...l.map((f) => f.price)) : null;
  }
  return null;
}

async function refreshPrices(onEach) {
  const list = getWatch();
  const hits = [];
  for (const it of list) {
    try {
      const p = await currentPrice(it);
      if (p != null) {
        it.prev = it.last;
        it.last = p;
        it.lastAt = Date.now();
      }
    } catch {
      /* einzelne Fehler überspringen */
    }
    if (it.target && it.last != null && it.last <= it.target) hits.push(it);
    onEach?.(it);
  }
  setWatch(list);
  store.set('lastCheck', Date.now());
  notify(hits);
  return hits;
}

function notify(hits) {
  const seen = store.get('notified', {});
  for (const it of hits) {
    if (seen[it.key] === it.last) continue;
    seen[it.key] = it.last;
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification('Preisalarm', { body: `${it.name}: ${fmt(it.last)} (Wunsch ${fmt(it.target)})`, icon: 'icons/icon.svg' });
      } catch {
        /* manche Browser erlauben nur Service-Worker-Benachrichtigungen */
      }
    }
  }
  store.set('notified', seen);
}

function watchRow(it) {
  const hit = it.target && it.last != null && it.last <= it.target;
  const trend = it.prev && it.last ? it.last - it.prev : 0;
  return `<div class="card witem ${hit ? 'hit' : ''}" data-key="${esc(it.key)}">
    ${it.img ? `<img class="thumb" src="${esc(it.img)}" alt="" referrerpolicy="no-referrer">` : `<div class="thumb" style="display:grid;place-items:center;font-size:28px">${{ flight: '✈', car: '🚗' }[it.source] || '🛒'}</div>`}
    <div class="grow">
      <a href="#/p/${esc(it.key)}" class="name" style="color:inherit;text-decoration:none"><b>${esc(it.name)}</b></a>
      <div class="row small" style="margin-top:4px">
        <span class="price">${fmt(it.last)}</span>
        ${trend ? `<span class="${trend < 0 ? 'good' : 'bad'}">${trend < 0 ? '▼' : '▲'} ${fmt(Math.abs(trend))}</span>` : ''}
        ${hit ? '<span class="tag" style="background:var(--good);color:#fff">Wunschpreis erreicht</span>' : ''}
        ${it.recorded ? '<span class="muted">● zeichnet auf</span>' : ''}
        <span class="muted">${it.lastAt ? 'Stand ' + new Date(it.lastAt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}</span>
      </div>
    </div>
    <label class="small muted">Wunschpreis<br><input class="target" type="number" inputmode="decimal" step="0.01" value="${it.target ?? ''}" placeholder="€"></label>
  </div>`;
}

function viewWatch() {
  const list = getWatch();
  app.innerHTML = `
    <section class="card row" style="justify-content:space-between">
      <div><h1>Merkliste</h1><span class="muted small">${list.length} Einträge · Preisalarm, sobald der Wunschpreis erreicht ist</span></div>
      <button class="btn primary" id="refresh" ${list.length ? '' : 'disabled'}>Preise aktualisieren</button>
    </section>
    <section class="watch" id="wl">${list.length ? list.map(watchRow).join('') : '<div class="empty">Noch nichts gemerkt. Öffne ein Produkt oder einen Flug und tippe auf „☆ Merken“.</div>'}</section>`;
  const bind = () =>
    $$('#wl .witem').forEach((row) => {
      $('input', row).onchange = async (e) => {
        const v = e.target.value ? Number(e.target.value) : null;
        const l = getWatch().map((x) => (x.key === row.dataset.key ? { ...x, target: v } : x));
        setWatch(l);
        const it = l.find((x) => x.key === row.dataset.key);
        if (it.recorded) await serverWatch('add', it).catch((er) => toast(er.message));
        toast('Wunschpreis gespeichert');
      };
    });
  bind();
  $('#refresh').onclick = async () => {
    const b = $('#refresh');
    b.disabled = true;
    b.textContent = 'Aktualisiere …';
    const hits = await refreshPrices((it) => {
      const row = $(`#wl .witem[data-key="${CSS.escape(it.key)}"]`);
      if (row) row.outerHTML = watchRow(it);
      bind();
    });
    b.disabled = false;
    b.textContent = 'Preise aktualisieren';
    toast(hits.length ? `${hits.length}× Wunschpreis erreicht!` : 'Alle Preise aktualisiert');
  };
}

// ---------- Vergleich ----------
async function viewCompare() {
  const keys = store.get('compare', []);
  if (!keys.length) {
    app.innerHTML = `<div class="card empty">Noch nichts im Vergleich. Öffne Produkte und tippe auf „+ Vergleich“ (bis zu 6).</div>`;
    return;
  }
  app.innerHTML = spinner();
  const items = await Promise.all(keys.map((k) => loadProduct(k).catch((e) => ({ key: k, name: metaGet(k)?.name || k, error: e.message, series: [], own: [] }))));
  let range = store.get('range', 365);
  let relative = store.get('relative', false);
  app.innerHTML = `
    <section class="card">
      <div class="row" style="justify-content:space-between">
        <h1 style="margin:0">Vergleich</h1>
        <div class="row">
          <div class="seg" id="ranges">${RANGES.map(([d, l]) => `<button data-d="${d}">${l}</button>`).join('')}</div>
          <button class="btn" id="rel">Prozent</button>
        </div>
      </div>
      <div class="chartbox" style="margin-top:14px"><canvas id="ch"></canvas></div>
    </section>
    <section class="card"><table id="ct"></table></section>`;
  const render = () => {
    charts.forEach((c) => c.destroy());
    charts = [];
    $$('#ranges button').forEach((b) => b.classList.toggle('on', Number(b.dataset.d) === range));
    $('#rel').classList.toggle('on', relative);
    const rows = items.map((it, i) => {
      const data = inRange(it.series?.[0]?.data?.length ? it.series[0].data : it.own || [], range);
      return { it, data, st: stats(data), color: COLORS[i % COLORS.length] };
    });
    drawChart(
      $('#ch'),
      rows.map((r) => ({ label: r.it.name.slice(0, 40), data: r.data, stepped: !['flight', 'car'].includes(r.it.source), color: r.color })),
      { relative }
    );
    $('#ct').innerHTML = `<thead><tr><th>Produkt</th><th class="num">Aktuell</th><th class="num">Tief</th><th class="num">Ø</th><th class="num">Hoch</th><th></th></tr></thead><tbody>${rows
      .map(
        (r) => `<tr><td><span style="color:${r.color}">●</span> <a href="#/p/${esc(r.it.key)}">${esc(r.it.name)}</a>${r.it.error ? `<br><span class="bad small">${esc(r.it.error)}</span>` : ''}</td>
        <td class="num"><b>${fmt(r.it.current ?? r.st?.last)}</b></td><td class="num good">${fmt(r.st?.min[1])}</td><td class="num">${fmt(r.st?.avg)}</td><td class="num bad">${fmt(r.st?.max[1])}</td>
        <td class="num"><button class="btn small" data-rm="${esc(r.it.key)}">✕</button></td></tr>`
      )
      .join('')}</tbody>`;
    $$('[data-rm]').forEach(
      (b) =>
        (b.onclick = () => {
          store.set('compare', store.get('compare', []).filter((k) => k !== b.dataset.rm));
          updateBadges();
          viewCompare();
        })
    );
  };
  $$('#ranges button').forEach(
    (b) =>
      (b.onclick = () => {
        range = Number(b.dataset.d);
        store.set('range', range);
        render();
      })
  );
  $('#rel').onclick = () => {
    relative = !relative;
    store.set('relative', relative);
    render();
  };
  render();
}

// ---------- Flüge ----------
function flightParamsFromId(id) {
  const [from, to, depart, ret, direct, flight] = id.split('|');
  return { from, to, depart, return: ret || '', direct: direct === '1' ? '1' : '', flight: flight || '' };
}

function flightName(fp) {
  const d = (s) => (s.length === 7 ? new Date(s + '-01').toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }) + ' (flexibel)' : new Date(s).toLocaleDateString('de-DE'));
  return `✈ ${fp.from} → ${fp.to} · ${d(fp.depart)}${fp.return ? ' · zurück ' + d(fp.return) : ''}${fp.direct ? ' · direkt' : ''}${fp.flight ? ' · ' + fp.flight : ''}`;
}

function flightTable(list) {
  return `<table><thead><tr><th>Abflug</th><th>Flug</th><th>Umstiege</th><th class="num">Preis</th><th></th></tr></thead><tbody>
  ${list
    .map(
      (f) => `<tr><td>${fdt(f.departure)}${f.return ? `<br><span class="muted small">zurück ${fdt(f.return)}</span>` : ''}</td>
      <td>${esc(f.flight || f.airline || '–')}</td>
      <td>${f.transfers === 0 ? 'direkt' : f.transfers ?? '–'}${f.return && f.returnTransfers != null ? ` / ${f.returnTransfers === 0 ? 'direkt' : f.returnTransfers}` : ''}</td>
      <td class="num"><b>${fmt(f.price)}</b></td>
      <td class="num">${f.link ? `<a href="${esc(f.link)}" target="_blank" rel="noopener">ansehen ↗</a>` : ''}</td></tr>`
    )
    .join('')}</tbody></table>`;
}

function airportInput(id, label, value) {
  return `<label class="field"><span class="small muted">${label}</span>
    <input id="${id}" list="${id}-list" value="${esc(value)}" placeholder="Stadt oder Code, z. B. Frankfurt" autocomplete="off" required>
    <datalist id="${id}-list"></datalist></label>`;
}

function bindAirport(id) {
  const inp = $('#' + id);
  let t;
  inp.addEventListener('input', () => {
    clearTimeout(t);
    const q = inp.value.trim();
    if (q.length < 2 || /^[A-Z]{3}\b/.test(q)) return;
    t = setTimeout(async () => {
      try {
        const list = await api('/flights/airports', { q });
        $(`#${id}-list`).innerHTML = list
          .map((a) => `<option value="${esc(a.code)} – ${esc(a.name)}${a.type === 'city' ? ' (alle Flughäfen)' : ''}, ${esc(a.country || '')}">`)
          .join('');
      } catch {
        /* Vorschläge sind optional */
      }
    }, 250);
  });
}
const codeOf = (s) => (String(s).trim().toUpperCase().match(/^[A-Z]{3}/) || [''])[0];

async function viewFlights(params) {
  const caps = await getCaps();
  const fp = {
    from: params.get('from') || '',
    to: params.get('to') || '',
    depart: params.get('depart') || '',
    return: params.get('return') || '',
    direct: params.get('direct') || '',
    flight: params.get('flight') || '',
  };
  const flexible = fp.depart.length === 7;
  app.innerHTML = `
    <section class="card">
      <h1>✈ Flugpreis-Tracker</h1>
      <p class="muted small" style="margin-top:0">Für eine Strecke, einen ganzen Monat oder einen bestimmten Flug. Preise stammen aus den Suchen der letzten Tage bei Aviasales und können beim Buchen abweichen.</p>
      ${caps.flights === false ? '<p class="warn small">Im Worker ist noch kein Travelpayouts-Token hinterlegt. Siehe Anleitung im README.</p>' : ''}
      <form id="ff">
        <div class="row" style="align-items:flex-end">
          <div class="grow">${airportInput('fFrom', 'Von', fp.from)}</div>
          <button type="button" class="btn" id="swap" style="margin-bottom:12px" title="Tauschen">⇄</button>
          <div class="grow">${airportInput('fTo', 'Nach', fp.to)}</div>
        </div>
        <div class="row" style="align-items:flex-end">
          <label class="field grow"><span class="small muted">Hinflug</span><input id="fDep" type="date" value="${esc(flexible ? fp.depart + '-01' : fp.depart)}" required></label>
          <label class="field grow"><span class="small muted">Rückflug (optional)</span><input id="fRet" type="date" value="${esc(fp.return)}"></label>
          <label class="field grow"><span class="small muted">Flugnummer (optional)</span><input id="fNo" placeholder="z. B. LH1130" value="${esc(fp.flight)}"></label>
        </div>
        <div class="row">
          <label class="row small"><input type="checkbox" id="fFlex" ${flexible ? 'checked' : ''}> ganzer Monat (flexibel)</label>
          <label class="row small"><input type="checkbox" id="fDir" ${fp.direct ? 'checked' : ''}> nur Direktflüge</label>
          <button class="btn primary" style="margin-left:auto">Flüge suchen</button>
        </div>
      </form>
    </section>
    <section id="fres"></section>`;
  bindAirport('fFrom');
  bindAirport('fTo');
  $('#swap').onclick = () => {
    const a = $('#fFrom').value;
    $('#fFrom').value = $('#fTo').value;
    $('#fTo').value = a;
  };
  $('#ff').onsubmit = (e) => {
    e.preventDefault();
    const from = codeOf($('#fFrom').value);
    const to = codeOf($('#fTo').value);
    if (!from || !to) return toast('Bitte Flughäfen aus der Vorschlagsliste wählen oder den 3-Buchstaben-Code eingeben.');
    const dep = $('#fDep').value;
    const q = new URLSearchParams({
      from,
      to,
      depart: $('#fFlex').checked ? dep.slice(0, 7) : dep,
      return: $('#fRet').value,
      direct: $('#fDir').checked ? '1' : '',
      flight: $('#fNo').value.toUpperCase().replace(/\s/g, ''),
    });
    for (const [k, v] of [...q]) if (!v) q.delete(k);
    location.hash = '#/fluege?' + q;
  };
  if (fp.from && fp.to && fp.depart) runFlights(fp);
  else showFlightWatch();
}

function showFlightWatch() {
  const w = getWatch().filter((x) => x.source === 'flight');
  $('#fres').innerHTML = w.length
    ? `<h2>Beobachtete Flüge</h2><div class="watch">${w.map(watchRow).join('')}</div>`
    : '<div class="empty">Tipp: Mit „ganzer Monat“ siehst du für jeden Tag den günstigsten Preis.</div>';
}

async function runFlights(fp) {
  const box = $('#fres');
  box.innerHTML = spinner();
  const idStr = [fp.from, fp.to, fp.depart, fp.return, fp.direct ? '1' : '0', fp.flight].join('|');
  const key = 'f-' + hash(idStr);
  const name = flightName(fp);
  try {
    const [list, cal] = await Promise.all([
      api('/flights/search', fp),
      api('/flights/calendar', { from: fp.from, to: fp.to, month: fp.depart.slice(0, 7), direct: fp.direct }).catch(() => []),
    ]);
    const cheapest = list.length ? Math.min(...list.map((f) => f.price)) : null;
    const it = getWatch().find((x) => x.key === key);
    box.innerHTML = `
      <section class="card">
        <div class="row" style="justify-content:space-between">
          <div><h2 style="margin:0">${esc(name)}</h2><span class="muted small">${list.length} Flüge gefunden</span></div>
          <div class="row"><span class="price" style="font-size:22px">${cheapest != null ? 'ab ' + fmt(cheapest) : '–'}</span>
            <button class="btn ${it ? 'on' : ''}" id="fWatch">${it ? '★ Beobachtet' : '☆ Beobachten'}</button>
            <a class="btn" href="#/p/${key}" id="fHist">Verlauf</a></div>
        </div>
      </section>
      ${cal.length ? `<section class="card"><h2>Günstigster Preis pro Abflugtag im ${new Date(fp.depart.slice(0, 7) + '-01').toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</h2>
        <div class="chartbox" style="height:240px"><canvas id="cal"></canvas></div>
        <p class="muted small">Tippe auf einen Balken, um diesen Tag zu suchen.</p></section>` : ''}
      <section class="card"><h2>Flüge</h2>${list.length ? flightTable(list.slice(0, 30)) : '<p class="muted">Für diese Auswahl liegen gerade keine Preise vor. Versuch „ganzer Monat“ oder ohne „nur Direktflüge“.</p>'}</section>`;

    $('#fHist').onclick = () => metaSet(key, { source: 'flight', id: idStr, name });
    $('#fWatch').onclick = () => {
      metaSet(key, { source: 'flight', id: idStr, name });
      let l = getWatch();
      if (l.find((x) => x.key === key)) {
        if (l.find((x) => x.key === key).recorded) return toast('Erst in der Verlaufsansicht die Aufzeichnung beenden.');
        l = l.filter((x) => x.key !== key);
        $('#fWatch').textContent = '☆ Beobachten';
        $('#fWatch').classList.remove('on');
      } else {
        l.push({ key, source: 'flight', id: idStr, name, img: null, last: cheapest, lastAt: Date.now(), target: null, recorded: false });
        $('#fWatch').textContent = '★ Beobachtet';
        $('#fWatch').classList.add('on');
        toast('Beobachtet. Wunschpreis und tägliche Aufzeichnung stellst du unter „Verlauf“ ein.');
      }
      setWatch(l);
    };

    if (cal.length && window.Chart) {
      const min = Math.min(...cal.map((c) => c.price));
      charts.push(
        new Chart($('#cal'), {
          type: 'bar',
          data: {
            labels: cal.map((c) => new Date(c.day).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit' })),
            datasets: [{ label: 'ab', data: cal.map((c) => c.price), backgroundColor: cal.map((c) => (c.price === min ? '#16a34a' : COLORS[0] + '99')) }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: (it) => `ab ${fmt(it.parsed.y)}${cal[it.dataIndex].flight ? ' · ' + cal[it.dataIndex].flight : ''}` } } },
            scales: { y: { ticks: { callback: (v) => v + ' €' } } },
            onClick: (_, els) => {
              if (!els.length) return;
              const day = cal[els[0].index].day;
              const q = new URLSearchParams({ ...fp, depart: day });
              for (const [k, v] of [...q]) if (!v) q.delete(k);
              location.hash = '#/fluege?' + q;
            },
          },
        })
      );
    }
  } catch (e) {
    box.innerHTML = errorBox(e);
  }
}

// ---------- Autos (Gebraucht & Neuwagen) ----------
const FUELS = [
  ['', 'Alle Antriebe'],
  ['E', 'Elektro'],
  ['2', 'Plug-in-Hybrid (Elektro/Benzin)'],
  ['3', 'Hybrid (Elektro/Diesel)'],
  ['B', 'Benzin'],
  ['D', 'Diesel'],
  ['L', 'Autogas (LPG)'],
];
const CAR_KEYS = ['kind', 'make', 'model', 'fuel', 'priceto', 'kmto', 'fregfrom', 'zip', 'zipr'];
const nf = (n) => (n == null ? '–' : Number(n).toLocaleString('de-DE'));

function carQuery(obj) {
  const q = new URLSearchParams();
  for (const k of CAR_KEYS) {
    const v = String(obj[k] ?? '').trim();
    if (v) q.set(k, v);
  }
  return q.toString();
}

function carName(c) {
  const fuel = FUELS.find(([k]) => k === (c.fuel || ''))?.[1];
  return [
    `🚗 ${c.make || 'Alle Marken'} ${c.model || ''}`.trim(),
    c.kind === 'new' ? 'Neuwagen' : 'gebraucht',
    c.fuel ? fuel : '',
    c.priceto ? `bis ${nf(c.priceto)} €` : '',
    c.kmto ? `bis ${nf(c.kmto)} km` : '',
    c.fregfrom ? `ab EZ ${c.fregfrom}` : '',
    c.zip ? `${c.zipr || 50} km um ${c.zip}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function carTable(list) {
  if (!list.length) return '<p class="muted">Keine Angebote.</p>';
  return `<table><thead><tr><th>Fahrzeug</th><th>EZ</th><th class="num">km</th><th>Ort</th><th class="num">Preis</th><th></th></tr></thead><tbody>
  ${list
    .map(
      (l) => `<tr><td>${esc(l.title)}${l.seller ? `<br><span class="muted small">${esc(l.seller)}</span>` : ''}</td>
      <td>${esc(l.reg || '–')}</td><td class="num">${nf(l.km)}</td><td class="small">${esc(l.place || '')}</td>
      <td class="num"><b>${fmt(l.price)}</b></td>
      <td class="num">${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener">Inserat ↗</a><br><button class="btn small" data-trackcar="${esc(l.url)}" data-title="${esc(l.title)}" data-price="${l.price}" style="margin-top:4px">☆ Inserat merken</button>` : ''}</td></tr>`
    )
    .join('')}</tbody></table>`;
}

function bindCarTracking() {
  $$('[data-trackcar]').forEach(
    (b) =>
      (b.onclick = () => {
        const url = b.dataset.trackcar;
        const key = 'u-' + hash(url);
        const name = '🚗 ' + b.dataset.title;
        metaSet(key, { source: 'shop', id: url, name });
        const l = getWatch();
        if (!l.find((x) => x.key === key)) {
          l.push({ key, source: 'shop', id: url, name, img: null, last: Number(b.dataset.price) || null, lastAt: Date.now(), target: null, recorded: false });
          setWatch(l);
        }
        b.textContent = '★ gemerkt';
        toast('Inserat in der Merkliste. Preisänderungen siehst du beim Aktualisieren.');
      })
  );
}

function viewCars(params) {
  const c = Object.fromEntries(CAR_KEYS.map((k) => [k, params.get(k) || '']));
  c.kind = c.kind || store.get('carKind', 'used');
  store.set('carKind', c.kind);
  const used = c.kind !== 'new';
  app.innerHTML = `
    <section class="card">
      <h1>🚗 Auto-Preistracker</h1>
      <div class="seg" style="margin:6px 0 12px"><button data-kind="used" class="${used ? 'on' : ''}">Gebrauchtwagen</button><button data-kind="new" class="${used ? '' : 'on'}">Neuwagen</button></div>
      <form id="cf">
        <div class="row">
          <label class="field grow"><span class="small muted">Marke</span><input id="cMake" value="${esc(c.make)}" placeholder="z. B. Tesla, VW, Hyundai"></label>
          <label class="field grow"><span class="small muted">Modell</span><input id="cModel" value="${esc(c.model)}" placeholder="z. B. Model 3, ID.3, Kona"></label>
          <label class="field grow"><span class="small muted">Antrieb</span><select id="cFuel" style="padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);width:100%">${FUELS.map(
            ([k, l]) => `<option value="${k}" ${k === c.fuel ? 'selected' : ''}>${l}</option>`
          ).join('')}</select></label>
        </div>
        <div class="row">
          <label class="field grow"><span class="small muted">Preis bis (€)</span><input id="cPrice" type="number" inputmode="numeric" value="${esc(c.priceto)}"></label>
          ${used ? `<label class="field grow"><span class="small muted">Kilometer bis</span><input id="cKm" type="number" inputmode="numeric" value="${esc(c.kmto)}"></label>
          <label class="field grow"><span class="small muted">Erstzulassung ab (Jahr)</span><input id="cReg" type="number" inputmode="numeric" value="${esc(c.fregfrom)}" placeholder="z. B. 2021"></label>` : ''}
          <label class="field grow"><span class="small muted">PLZ (optional)</span><input id="cZip" inputmode="numeric" value="${esc(c.zip)}" placeholder="leer = ganz DE"></label>
          <label class="field grow"><span class="small muted">Umkreis</span><select id="cZipr" style="padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);width:100%">${[
            ['25', '25 km'],
            ['50', '50 km'],
            ['100', '100 km'],
            ['200', '200 km'],
          ]
            .map(([k, l]) => `<option value="${k}" ${k === (c.zipr || '50') ? 'selected' : ''}>${l}</option>`)
            .join('')}</select></label>
        </div>
        <div class="row"><span class="muted small">Daten von AutoScout24. Der Verlauf entsteht, wenn du eine Suche täglich aufzeichnen lässt.</span>
          <button class="btn primary" style="margin-left:auto">Autos suchen</button></div>
      </form>
    </section>
    <section id="cres"></section>`;
  $$('[data-kind]').forEach((b) => (b.onclick = () => (location.hash = '#/autos?' + carQuery({ ...c, kind: b.dataset.kind }))));
  $('#cf').onsubmit = (e) => {
    e.preventDefault();
    location.hash =
      '#/autos?' +
      carQuery({
        kind: c.kind,
        make: $('#cMake').value,
        model: $('#cModel').value,
        fuel: $('#cFuel').value,
        priceto: $('#cPrice').value,
        kmto: used ? $('#cKm').value : '',
        fregfrom: used ? $('#cReg').value : '',
        zip: $('#cZip').value,
        zipr: $('#cZip').value ? $('#cZipr').value : '',
      });
  };
  if (c.make || c.model || c.fuel || c.priceto) runCars(c);
  else {
    const w = getWatch().filter((x) => x.source === 'car' || x.name?.startsWith('🚗'));
    $('#cres').innerHTML = w.length ? `<h2>Beobachtete Autos</h2><div class="watch">${w.map(watchRow).join('')}</div>` : '<div class="empty">Gib mindestens eine Marke ein.</div>';
  }
}

async function runCars(c) {
  const box = $('#cres');
  box.innerHTML = spinner();
  const qs = carQuery(c);
  const key = 'a-' + hash(qs);
  const name = carName(c);
  try {
    const r = await api('/cars', { ...Object.fromEntries(new URLSearchParams(qs)), pages: 3 });
    const st = r.stats;
    const it = getWatch().find((x) => x.key === key);
    box.innerHTML = `
      <section class="card">
        <div class="row" style="justify-content:space-between">
          <div class="grow"><h2 style="margin:0">${esc(name)}</h2>
            <span class="muted small">${nf(r.total)} Angebote insgesamt · ${r.sampled} ausgewertet (die günstigsten) · <a href="${esc(r.searchUrl)}" target="_blank" rel="noopener">bei AutoScout24 ↗</a></span></div>
          <div class="row"><button class="btn ${it ? 'on' : ''}" id="cWatch">${it ? '★ Beobachtet' : '☆ Suche beobachten'}</button>
            <a class="btn" href="#/p/${key}" id="cHist">Verlauf</a></div>
        </div>
        ${
          st
            ? `<div class="stats" style="margin-top:14px">
          <div class="stat"><div class="l">Günstigstes</div><div class="v good">${fmt(st.min)}</div></div>
          <div class="stat"><div class="l">Untere 25 %</div><div class="v">${fmt(st.p25)}</div></div>
          <div class="stat"><div class="l">Median*</div><div class="v">${fmt(st.median)}</div></div>
          <div class="stat"><div class="l">Obere 25 %</div><div class="v">${fmt(st.p75)}</div></div>
        </div><p class="muted small">* Median der ausgewerteten, nach Preis sortierten Angebote – bei sehr vielen Treffern liegt der echte Marktmedian höher. Filter enger setzen für genauere Werte.</p>`
            : ''
        }
      </section>
      ${r.listings.length ? `<section class="card"><h2>${c.kind === 'new' ? 'Preise der Angebote' : 'Preis nach Kilometerstand'}</h2><div class="chartbox" style="height:300px"><canvas id="cch"></canvas></div></section>` : ''}
      <section class="card"><h2>Günstigste Angebote</h2>${carTable(r.listings.slice(0, 30))}</section>`;
    bindCarTracking();
    $('#cHist').onclick = () => metaSet(key, { source: 'car', id: qs, name });
    $('#cWatch').onclick = () => {
      metaSet(key, { source: 'car', id: qs, name });
      let l = getWatch();
      if (l.find((x) => x.key === key)) {
        if (l.find((x) => x.key === key).recorded) return toast('Erst in der Verlaufsansicht die Aufzeichnung beenden.');
        l = l.filter((x) => x.key !== key);
        $('#cWatch').textContent = '☆ Suche beobachten';
        $('#cWatch').classList.remove('on');
      } else {
        l.push({ key, source: 'car', id: qs, name, img: null, last: st?.min ?? null, lastAt: Date.now(), target: null, recorded: false });
        $('#cWatch').textContent = '★ Beobachtet';
        $('#cWatch').classList.add('on');
        toast('Beobachtet. Preisalarm (für das günstigste Angebot) und Aufzeichnung unter „Verlauf“.');
      }
      setWatch(l);
    };
    if (r.listings.length && window.Chart) {
      const usedChart = c.kind !== 'new' && r.listings.some((l) => l.km != null);
      const pts = usedChart
        ? r.listings.filter((l) => l.km != null).map((l) => ({ x: l.km, y: l.price, l }))
        : r.listings.map((l, i) => ({ x: i + 1, y: l.price, l }));
      charts.push(
        new Chart($('#cch'), {
          type: 'scatter',
          data: { datasets: [{ data: pts, backgroundColor: COLORS[0] + 'aa', pointRadius: 5, pointHoverRadius: 7 }] },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { label: (t) => `${t.raw.l.title} · ${fmt(t.raw.y)}${t.raw.l.km != null ? ' · ' + nf(t.raw.l.km) + ' km' : ''}${t.raw.l.reg ? ' · EZ ' + t.raw.l.reg : ''}` } },
            },
            scales: {
              x: { title: { display: true, text: usedChart ? 'Kilometerstand' : 'Angebot (nach Preis sortiert)' }, ticks: { callback: (v) => nf(v) } },
              y: { ticks: { callback: (v) => nf(v) + ' €' } },
            },
            onClick: (_, els) => {
              const u = els.length && pts[els[0].index].l.url;
              if (u) window.open(u, '_blank', 'noopener');
            },
          },
        })
      );
    }
  } catch (e) {
    box.innerHTML = errorBox(e);
  }
}

// ---------- Einstellungen ----------
async function viewSettings() {
  capsPromise = null;
  app.innerHTML = `
    <section class="card">
      <h1>Einstellungen</h1>
      <label class="field"><span class="small muted">Worker-Adresse</span>
        <input id="sUrl" value="${esc(workerUrl())}" placeholder="https://preistracker.dein-name.workers.dev"></label>
      <label class="field"><span class="small muted">App-Schlüssel (für „Täglich aufzeichnen“, derselbe Wert wie APP_KEY im Worker)</span>
        <input id="sKey" type="password" value="${esc(store.get('appKey', ''))}" autocomplete="off"></label>
      <div class="row"><button class="btn primary" id="sSave">Speichern</button>
      <button class="btn" id="sNotif">Benachrichtigungen erlauben</button></div>
    </section>
    <section class="card"><h2>Status</h2><div id="caps">${spinner()}</div></section>
    <section class="card">
      <h2>Merkliste sichern</h2>
      <p class="muted small">Die Merkliste liegt nur auf diesem Gerät. Mit Export/Import nimmst du sie auf ein anderes Gerät mit.</p>
      <div class="row"><button class="btn" id="sExp">Exportieren</button><button class="btn" id="sImp">Importieren</button></div>
      <textarea id="sData" style="width:100%;min-height:90px;margin-top:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);padding:8px" placeholder="Hier erscheint der Export bzw. hier einfügen zum Importieren"></textarea>
    </section>`;
  $('#sSave').onclick = () => {
    store.set('workerUrl', $('#sUrl').value.trim());
    store.set('appKey', $('#sKey').value.trim());
    toast('Gespeichert');
    viewSettings();
  };
  $('#sNotif').onclick = async () => {
    if (!('Notification' in window)) return toast('Dieser Browser unterstützt keine Benachrichtigungen.');
    const r = await Notification.requestPermission();
    toast(r === 'granted' ? 'Benachrichtigungen erlaubt' : 'Nicht erlaubt');
  };
  $('#sExp').onclick = () => ($('#sData').value = JSON.stringify({ watch: getWatch(), meta: store.get('meta', {}), compare: store.get('compare', []) }));
  $('#sImp').onclick = () => {
    try {
      const d = JSON.parse($('#sData').value);
      if (d.meta) store.set('meta', { ...store.get('meta', {}), ...d.meta });
      if (d.compare) store.set('compare', d.compare);
      if (d.watch) setWatch(d.watch);
      toast('Importiert');
    } catch {
      toast('Das ist kein gültiger Export.');
    }
  };
  const c = await getCaps();
  const yes = (b) => (b ? '<span class="good">✓ aktiv</span>' : '<span class="muted">– nicht eingerichtet</span>');
  $('#caps').innerHTML = c.ok
    ? `<table>
        <tr><td>Worker</td><td>${yes(true)}</td></tr>
        <tr><td>Geizhals-Suche &amp; Verlauf</td><td>${yes(true)}</td></tr>
        <tr><td>Amazon über Keepa</td><td>${yes(c.keepa)}</td></tr>
        <tr><td>eBay neu &amp; gebraucht</td><td>${yes(c.ebay)}</td></tr>
        <tr><td>Flugpreise (Travelpayouts)</td><td>${yes(c.flights)}</td></tr>
        <tr><td>Tägliche Aufzeichnung</td><td>${yes(c.watch)}</td></tr>
      </table>`
    : `<p class="bad">${esc(c.error || 'Worker nicht erreichbar')}</p>`;
}

// ---------- Start ----------
function updateBadges() {
  const w = getWatch();
  const hits = w.filter((x) => x.target && x.last != null && x.last <= x.target).length;
  const ab = $('#alarmBadge');
  ab.hidden = !hits;
  ab.textContent = hits;
  const n = store.get('compare', []).length;
  const cb = $('#cmpBadge');
  cb.hidden = !n;
  cb.textContent = n;
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
updateBadges();
route();

// Beim Öffnen höchstens alle 3 Stunden im Hintergrund nach Preisalarmen schauen
if (getWatch().some((x) => x.target) && Date.now() - store.get('lastCheck', 0) > 3 * 36e5) {
  setTimeout(() => refreshPrices().then((h) => h.length && toast(`${h.length}× Wunschpreis erreicht – siehe Merkliste`, 5000)), 1500);
}
