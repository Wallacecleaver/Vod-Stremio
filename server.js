const express = require('express');
const crypto = require('crypto');
const path = require('path');
const store = require('./lib/store');
const cfgLib = require('./lib/config');
const addon = require('./lib/addon');
const src = require('./lib/sources');
const teams = require('./lib/teams');

const app = express();
const PORT = process.env.PORT || 7000;
const started = Date.now();
const stats = store.load('stats.json', { requests: { manifest: 0, catalog: 0, meta: 0, stream: 0 }, configs: {} });
const persistStats = () => store.save('stats.json', stats);

app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json());
app.use((req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); });

const base = req => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const pub = f => (req, res) => res.sendFile(path.join(__dirname, 'public', f));

function withConfig(req, res, next) {
  const cfg = cfgLib.decode(req.params.config);
  if (!cfg) return res.status(400).json({ error: 'configuration invalide' });
  cfg.channelIds = cfg.channels.map(src.addCustom).filter(Boolean);
  req.cfg = cfg;
  next();
}
const count = k => (req, res, next) => { stats.requests[k]++; persistStats(); next(); };

// ---------- pages ----------
app.get('/', (req, res) => res.redirect('/configure'));
app.get(['/configure', '/:config/configure'], pub('configure.html'));
app.get('/logo.svg', (req, res) => res.type('image/svg+xml').send(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="48" fill="#0b3d2e"/><circle cx="128" cy="128" r="84" fill="#fff"/><path d="M128 84l36 26-14 42h-44l-14-42z" fill="#0b3d2e"/><path d="M128 84V44M164 110l38-12M150 152l24 32M106 152l-24 32M92 110L54 98" stroke="#0b3d2e" stroke-width="8" stroke-linecap="round"/></svg>'));
app.get('/admin', pub('admin.html'));

// ---------- API publique (page de config) ----------
app.get('/api/leagues', (req, res) => res.json(teams.leagues.map(({ id, name }) => ({ id, name }))));
app.get('/api/teams', async (req, res) => res.json(await teams.leagueTeams(String(req.query.league || ''))));

// ---------- protocole Stremio ----------
app.get(['/manifest.json', '/:config/manifest.json'], withConfig, count('manifest'), (req, res) => {
  const key = crypto.createHash('sha1').update(req.params.config || 'default').digest('hex').slice(0, 10);
  if (req.params.config && Object.keys(stats.configs).length < 5000) {
    stats.configs[key] = { seen: Date.now(), teams: req.cfg.teams.map(t => t.n) };
    persistStats();
  }
  res.json(addon.manifest(req.cfg, base(req)));
});

const catalogHandler = async (req, res) => {
  const params = new URLSearchParams(decodeURIComponent(req.params.extra || ''));
  const metas = await addon.catalog(req.cfg, req.params.id, { search: params.get('search') || '', skip: params.get('skip') || 0 });
  res.set('Cache-Control', 'public, max-age=300').json({ metas });
};
app.get('/:config?/catalog/:type/:id/:extra.json', withConfig, count('catalog'), catalogHandler);
app.get('/:config?/catalog/:type/:id.json', withConfig, count('catalog'), catalogHandler);

app.get('/:config?/meta/:type/:id.json', withConfig, count('meta'), async (req, res) => {
  const m = await addon.meta(req.params.id);
  res.set('Cache-Control', 'public, max-age=3600').json(m ? { meta: m } : { meta: null });
});
app.get('/:config?/stream/:type/:id.json', withConfig, count('stream'), (req, res) => {
  res.json({ streams: addon.streams(req.params.id) });
});

// ---------- dashboard ----------
function auth(req, res, next) {
  const pw = process.env.ADMIN_PASSWORD;
  if (!pw) return res.status(503).json({ error: 'ADMIN_PASSWORD non défini : dashboard désactivé' });
  const a = Buffer.from(req.get('x-admin-key') || ''), b = Buffer.from(pw);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
  res.status(401).json({ error: 'mot de passe incorrect' });
}
const admin = express.Router();
admin.use(auth);

admin.get('/overview', (req, res) => {
  const all = src.allReplays();
  const perSource = {};
  for (const x of all) perSource[x.src.id] = (perSource[x.src.id] || 0) + 1;
  const topTeams = {};
  Object.values(stats.configs).forEach(c => c.teams.forEach(t => { topTeams[t] = (topTeams[t] || 0) + 1; }));
  res.json({
    uptimeSec: Math.round((Date.now() - started) / 1000),
    lastRefresh: src.meta.lastRefresh,
    videosStored: Object.keys(src.videos).length,
    replays: all.length,
    requests: stats.requests,
    installs: Object.keys(stats.configs).length,
    topTeams: Object.entries(topTeams).sort((a, b) => b[1] - a[1]).slice(0, 10),
    sources: src.sources().map(s => ({ ...s, replays: perSource[s.id] || 0, status: src.status[s.id] || null })),
  });
});
admin.get('/videos', (req, res) => {
  const limit = Math.min(+req.query.limit || 40, 200);
  res.json(src.allReplays().filter(x => !req.query.source || x.src.id === req.query.source).slice(0, limit)
    .map(x => ({ id: x.v.id, title: x.v.title, published: x.v.published, source: x.src.name, channel: x.v.channel })));
});
admin.post('/refresh', async (req, res) => {
  const id = req.body && req.body.id;
  if (id) { const s = src.sources().find(x => x.id === id); if (!s) return res.status(404).json({ error: 'source inconnue' }); await src.refreshSource(s); src.persistVideos(); }
  else await src.refreshAll();
  res.json({ ok: true });
});
admin.post('/sources', async (req, res) => {
  try {
    const s = src.addSource(req.body || {});
    await src.refreshSource(s); src.persistVideos();
    res.json(s);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
admin.patch('/sources/:id', (req, res) => {
  const s = src.sources().find(x => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'source inconnue' });
  if (typeof req.body.enabled === 'boolean') s.enabled = req.body.enabled;
  for (const k of ['name', 'league', 'include', 'exclude']) if (typeof req.body[k] === 'string') s[k] = req.body[k] || undefined;
  src.persistSources(); res.json(s);
});
admin.delete('/sources/:id', (req, res) => {
  src.setSources(src.sources().filter(x => x.id !== req.params.id));
  res.json({ ok: true });
});
app.use('/admin/api', admin);

module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => console.log(`Vod Foot sur http://localhost:${PORT}  (config: /configure, dashboard: /admin)`));
  src.refreshAll().catch(e => console.error('refresh initial', e.message));
  setInterval(() => src.refreshAll().catch(() => {}), (+process.env.REFRESH_MIN || 20) * 60e3).unref();
}
