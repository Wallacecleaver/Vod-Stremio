const src = require('./sources');
const teams = require('./teams');
const PAGE = 50;
const thumb = id => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

function manifest(cfg, base) {
  const extra = [{ name: 'search', isRequired: false }, { name: 'skip', isRequired: false }];
  const cat = (id, name) => ({ type: 'movie', id, name, extra });
  const catalogs = [];
  if (cfg.teams.length) catalogs.push(cat('vodfoot_mine', '⚽ Mes équipes'));
  if (cfg.perTeam) cfg.teams.slice(0, 8).forEach((t, i) => catalogs.push(cat('vodfoot_team_' + i, '⚽ ' + t.n)));
  cfg.leagues.forEach(l => { const L = teams.leagues.find(x => x.id === l); if (L) catalogs.push(cat('vodfoot_lg_' + l, '⚽ ' + L.name)); });
  if (cfg.showAll || !catalogs.length) catalogs.push(cat('vodfoot_all', '⚽ Redifs foot'));
  const configured = cfg.teams.length || cfg.leagues.length || cfg.channels.length;
  return {
    id: 'community.vodstremio.football',
    version: '0.1.0',
    name: 'Vod Foot',
    description: 'Rediffusions et résumés de matchs de football depuis les chaînes YouTube officielles. Catalogues par équipe et par championnat.',
    logo: base + '/logo.svg',
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie'],
    idPrefixes: ['vodfoot:'],
    catalogs,
    behaviorHints: { configurable: true, configurationRequired: !configured },
  };
}

function matches(x, cfg, catId) {
  if (catId === 'vodfoot_all') return true;
  if (catId.startsWith('vodfoot_lg_')) return x.src.league === catId.slice(11);
  if (catId.startsWith('vodfoot_team_')) { const t = cfg.teams[+catId.slice(13)]; return !!t && teams.matchTitle(x.v.title, t); }
  if (catId === 'vodfoot_mine') return cfg.channelIds.includes(x.src.id) || cfg.teams.some(t => teams.matchTitle(x.v.title, t));
  return false;
}

function preview(v) {
  return { id: 'vodfoot:' + v.id, type: 'movie', name: v.title, poster: thumb(v.id), posterShape: 'landscape' };
}

async function catalog(cfg, catId, extra) {
  await src.ensureFresh();
  let list = src.allReplays().filter(x => matches(x, cfg, catId));
  if (extra.search) {
    const words = teams.norm(extra.search).split(' ').filter(Boolean);
    list = list.filter(x => { const t = teams.norm(x.v.title); return words.every(w => t.includes(w)); });
  }
  const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
  return list.slice(skip, skip + PAGE).map(x => preview(x.v));
}

async function oembed(id) {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    return { id, title: j.title, channel: j.author_name, published: null, desc: '' };
  } catch { return null; }
}

async function meta(id) {
  const vid = id.replace(/^vodfoot:/, '');
  if (!/^[\w-]{11}$/.test(vid)) return null;
  const v = src.videos[vid] || await oembed(vid);
  if (!v) return null;
  const year = v.published ? new Date(v.published).getFullYear() : undefined;
  return {
    id: 'vodfoot:' + vid, type: 'movie', name: v.title, poster: thumb(vid), posterShape: 'landscape',
    background: `https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`,
    description: [v.channel ? 'Source : ' + v.channel : '', v.desc].filter(Boolean).join('\n\n'),
    releaseInfo: year ? String(year) : undefined, released: v.published || undefined, genres: ['Football'],
  };
}

function streams(id) {
  const vid = id.replace(/^vodfoot:/, '');
  if (!/^[\w-]{11}$/.test(vid)) return [];
  const v = src.videos[vid];
  const from = v && v.channel ? ' · ' + v.channel : '';
  return [
    { ytId: vid, title: '▶ YouTube officiel' + from },
    { externalUrl: 'https://www.youtube.com/watch?v=' + vid, title: 'Ouvrir sur YouTube' },
  ];
}

module.exports = { manifest, catalog, meta, streams };
