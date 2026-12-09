const store = require('./store');
const TTL = (+process.env.REFRESH_MIN || 20) * 60e3;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8', Cookie: 'CONSENT=YES+cb; SOCS=CAI' };
const DEFAULT_INCLUDE = /(highlights?|r[ée]sum[ée]|extended|full match|match complet|replay|r[ée]diff|all goals|tous les buts|buts|goals|zusammenfassung|resumen|sintesi|rewind)/i;
const DEFAULT_EXCLUDE = /(#shorts|\bshorts?\b|trailer|bande[- ]annonce|press conference|conf[ée]rence de presse|training|entra[iî]nement|interview|podcast|unboxing)/i;
const MAX_CUSTOM = 30;

let sources = store.load('sources.json', null) || require('../data/sources.default.json').map(s => ({ ...s, enabled: true }));
const videos = store.load('videos.json', {});
const meta = store.load('meta.json', { lastRefresh: 0 });
const status = {};
let refreshing = null;

const persistSources = () => store.save('sources.json', sources);
const persistVideos = () => store.save('videos.json', videos);

const unxml = s => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

function parseFeed(xml) {
  const channelTitle = unxml((xml.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
  const entries = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const e = m[1];
    const g = t => { const x = e.match(new RegExp('<' + t + '>([\\s\\S]*?)</' + t + '>')); return x ? unxml(x[1]).trim() : ''; };
    const id = g('yt:videoId');
    if (!id) continue;
    entries.push({
      id, title: g('title'), published: g('published'), desc: g('media:description').slice(0, 600),
      views: +((e.match(/<media:statistics views="(\d+)"/) || [])[1] || 0),
    });
  }
  return { channelTitle, entries };
}

async function resolveChannelId(src) {
  if (src.channelId) return src.channelId;
  if (!src.handle) throw new Error('ni handle ni channelId');
  const r = await fetch(`https://www.youtube.com/@${encodeURIComponent(src.handle)}`, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('page chaîne HTTP ' + r.status);
  const html = await r.text();
  const m = html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/channel_id=(UC[\w-]{22})/) || html.match(/youtube\.com\/channel\/(UC[\w-]{22})/);
  if (!m) throw new Error('channelId introuvable (handle invalide ? page de consentement ?)');
  src.channelId = m[1];
  persistSources();
  return src.channelId;
}

async function refreshSource(src) {
  const st = (status[src.id] = status[src.id] || {});
  st.lastFetch = Date.now();
  try {
    const cid = await resolveChannelId(src);
    const r = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${cid}`, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('flux RSS HTTP ' + r.status);
    const { channelTitle, entries } = parseFeed(await r.text());
    let added = 0;
    for (const e of entries) {
      if (!videos[e.id]) added++;
      videos[e.id] = { ...videos[e.id], ...e, sourceId: src.id, channel: channelTitle };
    }
    st.lastOk = Date.now(); st.error = null; st.feedCount = entries.length; st.added = added;
    return added;
  } catch (e) {
    st.error = e.message;
    return 0;
  }
}

function prune() {
  const cutoff = Date.now() - 120 * 864e5;
  const ids = Object.keys(videos);
  for (const id of ids) if (Date.parse(videos[id].published) < cutoff) delete videos[id];
  const rest = Object.values(videos).sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  rest.slice(4000).forEach(v => delete videos[v.id]);
}

async function refreshAll() {
  const list = sources.filter(s => s.enabled);
  for (let i = 0; i < list.length; i += 4) await Promise.all(list.slice(i, i + 4).map(refreshSource));
  prune();
  meta.lastRefresh = Date.now();
  store.save('meta.json', meta);
  persistVideos();
}

// Lance un rafraîchissement en arrière-plan (un seul à la fois) et renvoie sa promesse
function kick() {
  if (!refreshing) refreshing = refreshAll().catch(e => console.error('refresh', e.message)).finally(() => { refreshing = null; });
  return refreshing;
}
async function ensureFresh() {
  if (Date.now() - meta.lastRefresh < TTL) return;
  const p = kick();
  if (!Object.keys(videos).length) await p; // premier démarrage sans historique : on attend
}

function isReplay(v, src) {
  const inc = src && src.include ? new RegExp(src.include, 'i') : DEFAULT_INCLUDE;
  const exc = src && src.exclude ? new RegExp(src.exclude, 'i') : DEFAULT_EXCLUDE;
  return inc.test(v.title) && !exc.test(v.title);
}

function allReplays() {
  const byId = new Map(sources.map(s => [s.id, s]));
  return Object.values(videos)
    .map(v => ({ v, src: byId.get(v.sourceId) }))
    .filter(x => x.src && x.src.enabled && isReplay(x.v, x.src))
    .sort((a, b) => Date.parse(b.v.published) - Date.parse(a.v.published));
}

// chaîne perso saisie dans la config : @handle, UCxxxx ou URL YouTube
function addCustom(raw) {
  const s = String(raw).trim();
  let channelId = null, handle = null;
  const u = s.match(/youtube\.com\/channel\/(UC[\w-]{22})/i) || s.match(/^(UC[\w-]{22})$/);
  const h = s.match(/youtube\.com\/@([\w.\-]+)/i) || s.match(/^@?([\w.\-]{2,60})$/);
  if (u) channelId = u[1]; else if (h) handle = h[1]; else return null;
  const id = 'custom:' + (channelId || handle.toLowerCase());
  if (!sources.find(x => x.id === id)) {
    if (sources.filter(x => x.custom).length >= MAX_CUSTOM) return null;
    sources.push({ id, name: channelId || '@' + handle, handle, channelId, league: 'custom', custom: true, enabled: true });
    persistSources();
    refreshSource(sources[sources.length - 1]).then(persistVideos);
  }
  return id;
}

function addSource({ name, handle, channelId, league, include, exclude }) {
  const key = channelId || handle;
  if (!key) throw new Error('handle ou channelId requis');
  const id = (league || 'x') + ':' + String(key).toLowerCase().replace(/[^\w-]/g, '');
  if (sources.find(s => s.id === id)) throw new Error('source déjà présente');
  const s = { id, name: name || key, handle: handle || null, channelId: channelId || null, league: league || 'custom', enabled: true };
  if (include) s.include = include;
  if (exclude) s.exclude = exclude;
  sources.push(s); persistSources();
  return s;
}

module.exports = {
  parseFeed, sources: () => sources, status, videos, meta, ensureFresh, kick, refreshAll, refreshSource, allReplays,
  addCustom, addSource, persistSources, persistVideos, setSources: s => { sources = s; persistSources(); },
};
