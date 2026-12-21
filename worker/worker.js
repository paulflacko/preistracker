// Preistracker – Cloudflare Worker (Proxy)
// Reicht Anfragen an Geizhals (inoffiziell), Keepa (Amazon, optional) und beliebige Shop-Seiten weiter,
// weil der Browser diese Seiten wegen CORS nicht direkt abfragen darf.
//
// Umgebungsvariablen / Secrets (im Cloudflare-Dashboard oder per `wrangler secret put`):
//   ALLOWED_ORIGIN  z. B. https://paulflacko.github.io   (Pflicht)
//   KEEPA_KEY       Keepa-API-Schlüssel für Amazon-Preisverläufe (optional, kostenpflichtig)
//   APP_KEY         eigener Schlüssel, damit nur du die Aufzeichnungsliste ändern kannst (optional)
//   GH_TOKEN        GitHub-Token mit Schreibrecht auf das Repo (optional, für /watch)
//   GH_REPO         z. B. paulflacko/preistracker (optional, für /watch)
//   EBAY_CLIENT_ID / EBAY_CLIENT_SECRET  eBay-Entwicklerzugang (kostenlos) für Neu- und Gebrauchtangebote (optional)
//   TRAVELPAYOUTS_TOKEN  kostenloser Token von travelpayouts.com für den Flugpreis-Tracker (optional)

const GH_BASE = 'https://geizhals.de';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CACHE_SECONDS = 1800;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    try {
      if (request.method === 'POST' && url.pathname === '/watch') {
        return json(await watch(request, env), 200, cors);
      }
      if (request.method !== 'GET') return json({ error: 'Methode nicht erlaubt' }, 405, cors);

      // GET-Antworten kurz zwischenspeichern, um Geizhals nicht zu belasten
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      const cached = await cache.match(cacheKey);
      if (cached) return withCors(cached, cors);

      let data;
      switch (url.pathname) {
        case '/':
          data = {
            ok: true,
            keepa: !!env.KEEPA_KEY,
            ebay: !!(env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET),
            flights: !!env.TRAVELPAYOUTS_TOKEN,
            watch: !!(env.GH_TOKEN && env.GH_REPO && env.APP_KEY),
          };
          break;
        case '/search':
          data = await ghSearch(need(url, 'q'));
          break;
        case '/multi':
          data = await multiSearch(env, need(url, 'q'), url.searchParams);
          break;
        case '/ebay/item':
          data = await ebayItem(env, need(url, 'id'));
          break;
        case '/variants':
          data = await ghVariants(need(url, 'id'));
          break;
        case '/product':
          data = await ghProduct(need(url, 'id'));
          break;
        case '/history':
          data = await ghHistory(need(url, 'id'), Number(url.searchParams.get('days') || 365));
          break;
        case '/keepa/search':
          data = await keepaSearch(env, need(url, 'q'));
          break;
        case '/keepa/product':
          data = await keepaProduct(env, need(url, 'asin'));
          break;
        case '/shop':
          data = await shopPrice(need(url, 'url'));
          break;
        case '/cars':
          data = await carSearch(url.searchParams);
          break;
        case '/flights/airports':
          data = await airports(need(url, 'q'));
          break;
        case '/flights/search':
          data = await flightSearch(env, url.searchParams);
          break;
        case '/flights/calendar':
          data = await flightCalendar(env, url.searchParams);
          break;
        default:
          return json({ error: 'Unbekannter Pfad' }, 404, cors);
      }
      const res = json(data, 200, { ...cors, 'Cache-Control': `public, max-age=${CACHE_SECONDS}` });
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (err) {
      return json({ error: String(err.message || err) }, err.status || 500, cors);
    }
  },
};

// ---------- Hilfsfunktionen ----------

function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.length === 0 || allowed.includes(origin) || origin.startsWith('http://localhost');
  return {
    'Access-Control-Allow-Origin': ok ? origin || '*' : allowed[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-App-Key',
    Vary: 'Origin',
  };
}

function withCors(res, cors) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
  return r;
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

function need(url, key) {
  const v = url.searchParams.get(key);
  if (!v) throw Object.assign(new Error(`Parameter "${key}" fehlt`), { status: 400 });
  return v;
}

async function getHtml(target) {
  const r = await fetch(target, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'de-DE,de;q=0.9', Accept: 'text/html' },
    redirect: 'follow',
  });
  if (!r.ok) throw Object.assign(new Error(`Quelle antwortet mit ${r.status}`), { status: 502 });
  return r.text();
}

const decode = (s) =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const euro = (s) => Number(String(s).replace(/\./g, '').replace(',', '.'));

// ---------- Geizhals ----------

// Zerlegt eine Ergebnisliste (Suche oder Variantenseite) in Produkte
function parseList(html) {
  const chunks = html.split(/<article\b/i).slice(1);
  const out = [];
  const seen = new Set();
  for (const c of chunks) {
    const link = c.match(/href="((?:https:\/\/geizhals\.de)?\/?[^"]*?-([av])(\d+)\.html)"/i);
    if (!link) continue;
    const type = link[2].toLowerCase();
    const id = link[3];
    const key = type + id;
    if (seen.has(key)) continue;
    // Name: längster Linktext, der auf dieselbe Seite zeigt
    let name = '';
    const re = new RegExp(`<a[^>]+href="[^"]*-${type}${id}\\.html"[^>]*>([\\s\\S]*?)<\\/a>`, 'gi');
    for (const m of c.matchAll(re)) {
      const t = decode(m[1]);
      if (t.length > name.length && !/Angebot|Bewertung/i.test(t)) name = t;
    }
    if (!name) {
      const alt = c.match(/alt="([^"]{4,})"/i);
      name = alt ? decode(alt[1]) : `Produkt ${id}`;
    }
    const price = c.match(/€\s*([\d.]+,\d{2})/);
    const img = c.match(/<img[^>]+(?:data-src|src)="(https:\/\/[^"]*gzhls[^"]*)"/i);
    const offers = c.match(/(\d+)\s+Angebot/);
    seen.add(key);
    out.push({
      id,
      type, // a = Einzelprodukt (mit Preisverlauf), v = Gruppe von Varianten
      name,
      price: price ? euro(price[1]) : null,
      offers: offers ? Number(offers[1]) : null,
      img: img ? img[1] : null,
      url: link[1].startsWith('http') ? link[1] : `${GH_BASE}/${link[1].replace(/^\//, '')}`,
    });
  }
  return out;
}

async function ghSearch(q) {
  const html = await getHtml(`${GH_BASE}/?fs=${encodeURIComponent(q)}&hloc=de`);
  // Direkter Treffer: Geizhals leitet manchmal sofort auf eine Produktseite um
  const direct = html.match(/\?phist=(\d+)/);
  const list = parseList(html);
  if (!list.length && direct) {
    const p = await ghProduct(direct[1]);
    return [{ id: p.id, type: 'a', name: p.name, price: p.offers[0]?.price ?? null, img: p.img, url: p.url }];
  }
  return list;
}

async function ghVariants(id) {
  const html = await getHtml(`${GH_BASE}/v${id}.html`);
  return parseList(html).filter((p) => p.type === 'a');
}

async function ghProduct(id) {
  if (!/^\d+$/.test(id)) throw Object.assign(new Error('Ungültige ID'), { status: 400 });
  const html = await getHtml(`${GH_BASE}/a${id}.html`);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogImg = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
  const canon = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);

  // Angebotsliste: zu jedem Händler-Infolink den davor stehenden Preis und Shopnamen suchen
  const start = Math.max(0, html.search(/id="offerlist"/i));
  const section = html.slice(start);
  const offers = [];
  const seen = new Set();
  for (const m of section.matchAll(/href="https:\/\/geizhals\.de\/merchants\/([^"#?]+)"/gi)) {
    const slug = m[1];
    const before = section.slice(Math.max(0, m.index - 4000), m.index);
    const prices = [...before.matchAll(/€\s*([\d.]+,\d{2})/g)];
    const shops = [...before.matchAll(/<a[^>]+href="([^"]*\/redir\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((x) => ({ link: x[1], name: decode(x[2]) }))
      .filter((x) => x.name && !/zum Angebot|AGB/i.test(x.name));
    if (!prices.length || !shops.length) continue;
    const shop = shops[shops.length - 1];
    const k = slug + prices[prices.length - 1][1];
    if (seen.has(k)) continue;
    seen.add(k);
    offers.push({
      shop: shop.name,
      merchant: slug,
      price: euro(prices[prices.length - 1][1]),
      link: shop.link.replace(/&amp;/g, '&'),
    });
  }
  offers.sort((a, b) => a.price - b.price);
  return {
    id,
    name: h1 ? decode(h1[1]) : `Produkt ${id}`,
    img: ogImg ? ogImg[1] : null,
    url: canon ? canon[1] : `${GH_BASE}/a${id}.html`,
    offers: offers.slice(0, 40),
  };
}

async function ghHistory(id, days) {
  if (!/^\d+$/.test(id)) throw Object.assign(new Error('Ungültige ID'), { status: 400 });
  const r = await fetch(`${GH_BASE}/api/gh0/price_history`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': UA,
      Origin: GH_BASE,
      Referer: `${GH_BASE}/?phist=${id}`,
    },
    body: JSON.stringify({ id: [Number(id)], params: { days: Math.min(Math.max(days, 7), 3650), loc: 'de' } }),
  });
  if (!r.ok) throw Object.assign(new Error(`Geizhals-Verlauf: ${r.status}`), { status: 502 });
  const j = await r.json();
  // Format: [[Zeitstempel ms, Preis, Status], ...]
  return (j.response || []).filter((p) => p[1] != null).map((p) => [p[0], p[1]]);
}

// ---------- Mehrquellen-Suche ----------
// sources: geizhals,amazon,ebay   cond: new | used | all
async function multiSearch(env, q, p) {
  const want = (p.get('sources') || 'geizhals').split(',').map((s) => s.trim());
  const cond = ['new', 'used', 'all'].includes(p.get('cond')) ? p.get('cond') : 'new';
  const jobs = {
    geizhals: () => (cond === 'used' ? [] : ghSearch(q).then((l) => l.map((x) => ({ ...x, source: 'geizhals', condition: 'new' })))),
    amazon: () => (cond === 'used' ? [] : keepaSearch(env, q).then((l) => l.map((x) => ({ ...x, source: 'amazon', condition: 'new' })))),
    ebay: () => ebaySearch(env, q, cond),
  };
  const out = {};
  await Promise.all(
    want
      .filter((s) => jobs[s])
      .map(async (s) => {
        try {
          out[s] = { ok: true, items: await jobs[s]() };
        } catch (e) {
          out[s] = { ok: false, error: String(e.message || e), items: [] };
        }
      })
  );
  return out;
}

// ---------- eBay (offizielle Browse API, kostenloser Entwicklerzugang) ----------
let ebayToken = null;

async function ebayAuth(env) {
  if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET)
    throw Object.assign(new Error('Kein eBay-Zugang hinterlegt (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET)'), { status: 501 });
  if (ebayToken && ebayToken.until > Date.now() + 60000) return ebayToken.token;
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`),
    },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
  });
  const j = await r.json();
  if (!j.access_token) throw Object.assign(new Error(`eBay-Anmeldung: ${j.error_description || r.status}`), { status: 502 });
  ebayToken = { token: j.access_token, until: Date.now() + (j.expires_in || 7200) * 1000 };
  return ebayToken.token;
}

function mapEbay(i) {
  const cid = String(i.conditionId || '');
  return {
    id: i.itemId,
    type: 'ebay',
    source: 'ebay',
    name: i.title,
    price: i.price ? Number(i.price.value) : null,
    shipping: i.shippingOptions?.[0]?.shippingCost ? Number(i.shippingOptions[0].shippingCost.value) : null,
    condition: cid.startsWith('1') ? 'new' : 'used', // 1000/1500/1750 = neu, sonst gebraucht/generalüberholt
    conditionText: i.condition || '',
    buyingOptions: i.buyingOptions || [],
    img: i.image?.imageUrl || i.thumbnailImages?.[0]?.imageUrl || null,
    url: i.itemWebUrl,
    seller: i.seller?.username || null,
  };
}

async function ebaySearch(env, q, cond) {
  const token = await ebayAuth(env);
  const filters = ['buyingOptions:{FIXED_PRICE}', 'priceCurrency:EUR', 'itemLocationCountry:DE'];
  if (cond === 'new') filters.push('conditionIds:{1000|1500}');
  if (cond === 'used') filters.push('conditionIds:{2000|2010|2020|2030|2500|3000|4000|5000|6000}');
  const u = `https://api.ebay.com/buy/browse/v1/item_summary/search?q=${encodeURIComponent(q)}&limit=40&sort=price&filter=${encodeURIComponent(filters.join(','))}`;
  const r = await fetch(u, { headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_DE', 'Accept-Language': 'de-DE' } });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(`eBay: ${j.errors?.[0]?.message || r.status}`), { status: 502 });
  return (j.itemSummaries || []).map(mapEbay);
}

async function ebayItem(env, id) {
  const token = await ebayAuth(env);
  const r = await fetch(`https://api.ebay.com/buy/browse/v1/item/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_DE', 'Accept-Language': 'de-DE' },
  });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(`eBay: ${j.errors?.[0]?.message || r.status}`), { status: r.status === 404 ? 404 : 502 });
  return { ...mapEbay(j), available: j.estimatedAvailabilities?.[0]?.estimatedAvailabilityStatus !== 'OUT_OF_STOCK' };
}

// ---------- Keepa (Amazon) ----------

const KEEPA_DOMAIN = 3; // 3 = amazon.de
const keepaTime = (m) => (m + 21564000) * 60000; // Keepa-Minuten -> ms

function needKeepa(env) {
  if (!env.KEEPA_KEY) throw Object.assign(new Error('Kein Keepa-Schlüssel hinterlegt (KEEPA_KEY)'), { status: 501 });
}

async function keepaSearch(env, q) {
  needKeepa(env);
  const r = await fetch(
    `https://api.keepa.com/search?key=${env.KEEPA_KEY}&domain=${KEEPA_DOMAIN}&type=product&term=${encodeURIComponent(q)}`
  );
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(`Keepa: ${j.error.message || j.error.type}`), { status: 502 });
  return (j.products || []).slice(0, 20).map((p) => {
    const cur = lastKeepaPrice(p.csv);
    return {
      id: p.asin,
      type: 'amazon',
      name: p.title,
      price: cur,
      img: p.imagesCSV ? `https://m.media-amazon.com/images/I/${p.imagesCSV.split(',')[0]}` : null,
      url: `https://www.amazon.de/dp/${p.asin}`,
    };
  });
}

function lastKeepaPrice(csv) {
  if (!csv) return null;
  for (const idx of [0, 1]) {
    const arr = csv[idx];
    if (arr && arr.length >= 2) {
      const v = arr[arr.length - 1];
      if (v > 0) return v / 100;
    }
  }
  return null;
}

async function keepaProduct(env, asin) {
  needKeepa(env);
  if (!/^[A-Z0-9]{10}$/i.test(asin)) throw Object.assign(new Error('Ungültige ASIN'), { status: 400 });
  const r = await fetch(`https://api.keepa.com/product?key=${env.KEEPA_KEY}&domain=${KEEPA_DOMAIN}&asin=${asin}&history=1`);
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(`Keepa: ${j.error.message || j.error.type}`), { status: 502 });
  const p = (j.products || [])[0];
  if (!p) throw Object.assign(new Error('Produkt nicht gefunden'), { status: 404 });
  const series = (arr) => {
    const out = [];
    for (let i = 0; arr && i + 1 < arr.length; i += 2) if (arr[i + 1] > 0) out.push([keepaTime(arr[i]), arr[i + 1] / 100]);
    return out;
  };
  return {
    id: asin,
    name: p.title,
    img: p.imagesCSV ? `https://m.media-amazon.com/images/I/${p.imagesCSV.split(',')[0]}` : null,
    url: `https://www.amazon.de/dp/${asin}`,
    amazon: series(p.csv && p.csv[0]), // Verkauf durch Amazon
    marketplace: series(p.csv && p.csv[1]), // Drittanbieter neu
  };
}

// ---------- Beliebiger Shop (schema.org-Preis auf der Seite) ----------

async function shopPrice(target) {
  let u;
  try {
    u = new URL(target);
  } catch {
    throw Object.assign(new Error('Ungültige Adresse'), { status: 400 });
  }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Nur http/https'), { status: 400 });
  const html = await getHtml(u.toString());
  return { url: u.toString(), ...extractShopPrice(html) };
}

function extractShopPrice(html) {
  let name = null;
  let price = null;
  let currency = 'EUR';
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const stack = [data];
    while (stack.length) {
      const n = stack.pop();
      if (!n || typeof n !== 'object') continue;
      if (Array.isArray(n)) {
        stack.push(...n);
        continue;
      }
      const t = [].concat(n['@type'] || []);
      if (t.includes('Product') && n.name && !name) name = String(n.name);
      if (t.some((x) => /Offer/.test(x))) {
        const p = Number(n.price ?? n.lowPrice);
        if (p > 0 && (price == null || p < price)) {
          price = p;
          currency = n.priceCurrency || currency;
        }
      }
      for (const v of Object.values(n)) if (v && typeof v === 'object') stack.push(v);
    }
  }
  if (price == null) {
    const meta = html.match(/<meta[^>]+(?:property|itemprop)="(?:product:price:amount|price)"[^>]+content="([\d.,]+)"/i);
    if (meta) price = Number(meta[1].replace(',', '.'));
  }
  if (!name) {
    const t = html.match(/<title>([\s\S]*?)<\/title>/i);
    name = t ? decode(t[1]) : null;
  }
  return { name, price, currency };
}

// ---------- Autos (AutoScout24, Gebraucht- und Neuwagen) ----------
// Liest die öffentlichen Suchergebnisseiten. Keine offizielle Schnittstelle – kann sich ändern.

const AS24 = 'https://www.autoscout24.de';
const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-|-$/g, '');
const MAKE_ALIAS = { vw: 'volkswagen', mercedes: 'mercedes-benz', benz: 'mercedes-benz', 'land-rover': 'land-rover', citroen: 'citroen', skoda: 'skoda' };
const num = (v) => {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const d = String(v).replace(/[^\d]/g, '');
  return d ? Number(d) : null;
};

function carSearchUrl(p, page = 1) {
  const make = MAKE_ALIAS[slug(p.get('make'))] || slug(p.get('make'));
  const model = slug(p.get('model'));
  const q = new URLSearchParams({ atype: 'C', cy: 'D', sort: 'price', desc: '0', page: String(page) });
  q.set('offer', p.get('kind') === 'new' ? 'N,S' : 'U,J,D'); // N=neu, S=Tageszulassung / U=gebraucht, J=Jahreswagen, D=Vorführwagen
  const map = { fuel: 'fuel', priceto: 'priceto', kmto: 'kmto', fregfrom: 'fregfrom', zip: 'zip', zipr: 'zipr', powerfrom: 'powerfrom' };
  for (const [k, v] of Object.entries(map)) {
    const val = (p.get(k) || '').trim();
    if (val && /^[\w,]+$/.test(val)) q.set(v, val);
  }
  if (q.has('powerfrom')) q.set('powertype', 'kw');
  if (q.has('zip') && !q.has('zipr')) q.set('zipr', '50');
  const path = ['lst', make, make && model].filter(Boolean).join('/');
  return `${AS24}/${path}?${q}`;
}

function parseCars(html) {
  const out = [];
  let total = null;
  // 1) Daten aus __NEXT_DATA__ (Next.js)
  const nd = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nd) {
    try {
      const data = JSON.parse(nd[1]);
      const pp = data?.props?.pageProps || {};
      total = num(pp.numberOfResults);
      const stack = [pp];
      let listings = null;
      while (stack.length && !listings) {
        const n = stack.pop();
        if (!n || typeof n !== 'object') continue;
        if (Array.isArray(n.listings) && n.listings.length && n.listings[0]?.id) listings = n.listings;
        else for (const v of Object.values(n)) if (v && typeof v === 'object') stack.push(v);
      }
      for (const l of listings || []) {
        const v = l.vehicle || {};
        const t = l.tracking || {};
        const price = num(t.price) ?? num(l.price?.priceFormatted);
        if (!price) continue;
        out.push({
          id: String(l.id),
          title: [v.make, v.model, v.modelVersionInput].filter(Boolean).join(' '),
          price,
          km: num(t.mileage) ?? num(v.mileageInKm),
          reg: t.firstRegistration || v.firstRegistration || null,
          fuel: v.fuel || null,
          power: v.power || null,
          offer: v.offerType || l.offerType || null,
          seller: l.seller?.companyName || (l.seller?.type === 'Private' ? 'Privat' : l.seller?.type) || null,
          place: [l.location?.zip, l.location?.city].filter(Boolean).join(' '),
          img: Array.isArray(l.images) ? l.images[0] : null,
          url: l.url ? AS24 + l.url : null,
        });
      }
    } catch {
      /* weiter mit HTML */
    }
  }
  // 2) Rückfall: data-Attribute der Ergebnis-Artikel
  if (!out.length) {
    for (const m of html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article>/gi)) {
      const a = m[1];
      const attr = (n) => (a.match(new RegExp(`data-${n}="([^"]*)"`, 'i')) || [])[1];
      const price = num(attr('price'));
      if (!price) continue;
      const link = m[2].match(/href="(\/angebote\/[^"]+)"/);
      const h = m[2].match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
      const img = m[2].match(/<img[^>]+src="(https:\/\/[^"]+)"/i);
      out.push({
        id: attr('guid') || link?.[1] || String(out.length),
        title: h ? decode(h[1]) : [attr('make'), attr('model')].filter(Boolean).join(' '),
        price,
        km: num(attr('mileage')),
        reg: attr('first-registration') || null,
        fuel: attr('fuel-type') || null,
        power: null,
        offer: null,
        seller: null,
        place: attr('listing-zip-code') || '',
        img: img ? img[1] : null,
        url: link ? AS24 + link[1] : null,
      });
    }
  }
  if (total == null) {
    const t = html.match(/([\d.]+)\s+Angebote/);
    total = t ? num(t[1]) : out.length;
  }
  return { total, listings: out };
}

async function carSearch(p) {
  const pages = Math.min(Math.max(Number(p.get('pages') || 3), 1), 5);
  const first = carSearchUrl(p, 1);
  const all = [];
  let total = 0;
  for (let i = 1; i <= pages; i++) {
    const html = await getHtml(carSearchUrl(p, i));
    const r = parseCars(html);
    if (i === 1) total = r.total;
    for (const l of r.listings) if (!all.some((x) => x.id === l.id)) all.push(l);
    if (r.listings.length < 15 || all.length >= total) break;
  }
  all.sort((a, b) => a.price - b.price);
  const prices = all.map((l) => l.price);
  const q = (f) => (prices.length ? prices[Math.min(prices.length - 1, Math.floor(f * (prices.length - 1)))] : null);
  return {
    searchUrl: first,
    total,
    sampled: all.length,
    stats: prices.length ? { min: prices[0], p25: q(0.25), median: q(0.5), p75: q(0.75), max: prices[prices.length - 1] } : null,
    listings: all,
  };
}

// ---------- Flüge (Travelpayouts / Aviasales Data API, kostenloser Token) ----------
// Die Preise stammen aus Suchen der letzten Tage (Cache), nicht aus einer Live-Buchungsabfrage.

const TP = 'https://api.travelpayouts.com/aviasales/v3';

function needTp(env) {
  if (!env.TRAVELPAYOUTS_TOKEN)
    throw Object.assign(new Error('Kein Travelpayouts-Token hinterlegt (TRAVELPAYOUTS_TOKEN)'), { status: 501 });
}

const iata = (s, name) => {
  const v = String(s || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(v)) throw Object.assign(new Error(`${name}: 3-Buchstaben-Code nötig (z. B. FRA)`), { status: 400 });
  return v;
};
const dateOrMonth = (s, name, optional = false) => {
  if (!s && optional) return '';
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(s || '')) throw Object.assign(new Error(`${name}: Datum JJJJ-MM oder JJJJ-MM-TT`), { status: 400 });
  return s;
};

async function airports(q) {
  const u = `https://autocomplete.travelpayouts.com/places2?term=${encodeURIComponent(q)}&locale=de&types[]=airport&types[]=city`;
  const r = await fetch(u);
  const j = await r.json();
  return (j || []).slice(0, 10).map((p) => ({
    code: p.code,
    type: p.type,
    name: p.name,
    city: p.city_name || p.name,
    country: p.country_name,
  }));
}

function mapFlight(f) {
  return {
    from: f.origin_airport || f.origin,
    to: f.destination_airport || f.destination,
    price: f.price,
    airline: f.airline,
    flight: f.airline && f.flight_number ? `${f.airline}${f.flight_number}` : null,
    departure: f.departure_at,
    return: f.return_at || null,
    transfers: f.transfers ?? null,
    returnTransfers: f.return_transfers ?? null,
    duration: f.duration ?? f.duration_to ?? null,
    link: f.link ? `https://www.aviasales.com${f.link}` : null,
  };
}

async function flightSearch(env, p) {
  needTp(env);
  const from = iata(p.get('from'), 'Von');
  const to = iata(p.get('to'), 'Nach');
  const depart = dateOrMonth(p.get('depart'), 'Hinflug');
  const ret = dateOrMonth(p.get('return'), 'Rückflug', true);
  const direct = p.get('direct') === '1';
  const q = new URLSearchParams({
    origin: from,
    destination: to,
    departure_at: depart,
    sorting: 'price',
    direct: String(direct),
    currency: 'eur',
    limit: '50',
    page: '1',
    one_way: String(!ret),
    unique: 'false',
    market: 'de',
    token: env.TRAVELPAYOUTS_TOKEN,
  });
  if (ret) q.set('return_at', ret);
  const r = await fetch(`${TP}/prices_for_dates?${q}`);
  const j = await r.json();
  if (!j.success) throw Object.assign(new Error(`Travelpayouts: ${j.error || r.status}`), { status: 502 });
  let list = (j.data || []).map(mapFlight);
  const fn = (p.get('flight') || '').toUpperCase().replace(/\s/g, '');
  if (fn) list = list.filter((f) => f.flight === fn);
  return list;
}

async function flightCalendar(env, p) {
  needTp(env);
  const from = iata(p.get('from'), 'Von');
  const to = iata(p.get('to'), 'Nach');
  const month = (p.get('month') || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw Object.assign(new Error('Monat JJJJ-MM nötig'), { status: 400 });
  const q = new URLSearchParams({
    origin: from,
    destination: to,
    departure_at: month,
    group_by: 'departure_at',
    direct: String(p.get('direct') === '1'),
    currency: 'eur',
    market: 'de',
    token: env.TRAVELPAYOUTS_TOKEN,
  });
  const r = await fetch(`${TP}/grouped_prices?${q}`);
  const j = await r.json();
  if (!j.success) throw Object.assign(new Error(`Travelpayouts: ${j.error || r.status}`), { status: 502 });
  return Object.entries(j.data || {})
    .map(([day, f]) => ({ day, ...mapFlight(f) }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

// ---------- Aufzeichnungsliste im GitHub-Repo pflegen ----------

async function watch(request, env) {
  if (!env.GH_TOKEN || !env.GH_REPO) throw Object.assign(new Error('Aufzeichnung nicht eingerichtet'), { status: 501 });
  if (!env.APP_KEY || request.headers.get('X-App-Key') !== env.APP_KEY)
    throw Object.assign(new Error('Falscher App-Schlüssel'), { status: 401 });
  const body = await request.json();
  const item = body.item || {};
  if (!item.key || !/^[gkufae]-[\w-]{1,64}$/.test(item.key)) throw Object.assign(new Error('Ungültiger Eintrag'), { status: 400 });

  const api = `https://api.github.com/repos/${env.GH_REPO}/contents/data/tracked.json`;
  const headers = {
    Authorization: `Bearer ${env.GH_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'preistracker-worker',
  };
  const cur = await fetch(api, { headers });
  let list = [];
  let sha;
  if (cur.ok) {
    const j = await cur.json();
    sha = j.sha;
    list = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, '')))));
  }
  list = list.filter((x) => x.key !== item.key);
  if (body.action === 'add') {
    list.push({
      key: item.key,
      source: item.source,
      id: String(item.id || '').slice(0, 500),
      name: String(item.name || '').slice(0, 200),
      target: item.target ? Number(item.target) : null,
    });
  }
  const content = btoa(unescape(encodeURIComponent(JSON.stringify(list, null, 2) + '\n')));
  const put = await fetch(api, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `${body.action === 'add' ? 'Aufzeichnen' : 'Entfernen'}: ${String(item.name || item.key).slice(0, 60)}`,
      content,
      sha,
    }),
  });
  if (!put.ok) throw Object.assign(new Error(`GitHub: ${put.status}`), { status: 502 });
  return { ok: true, count: list.length };
}
