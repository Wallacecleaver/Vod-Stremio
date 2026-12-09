// Test de fumée : fetch externe mocké (YouTube / TheSportsDB), serveur réel en local.
const os = require('os'), path = require('path'), fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vod-'));
process.env.ADMIN_PASSWORD = 'secret';
process.env.TSDB_INTERVAL_MS = '0';
const realFetch = global.fetch;
const feed = vids => `<?xml version="1.0"?><feed xmlns:yt="x" xmlns:media="y"><title>Chaîne Test</title>` + vids.map(([id, t, d]) =>
  `<entry><yt:videoId>${id}</yt:videoId><title>${t}</title><published>${d}</published><media:group><media:description>desc</media:description><media:community><media:statistics views="10"/></media:community></media:group></entry>`).join('') + `</feed>`;
const now = Date.now(), day = 864e5, iso = n => new Date(now - n * day).toISOString();
global.fetch = async (url, opt) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, opt);
  if (u.includes('youtube.com/@')) return new Response('..."externalId":"UCaaaaaaaaaaaaaaaaaaaaaa"...', { status: 200 });
  if (u.includes('feeds/videos.xml')) return new Response(feed([
    ['AAAAAAAAAAA', 'PSG vs Marseille | Résumé du match &amp; buts', iso(1)],
    ['BBBBBBBBBBB', 'Lyon 2-1 Nice - Highlights', iso(2)],
    ['CCCCCCCCCCC', 'Interview du coach #shorts', iso(1)],
    ['DDDDDDDDDDD', 'Visite du stade', iso(3)],
  ]), { status: 200 });
  if (u.includes('searchteams.php')) return new Response(JSON.stringify({ teams: decodeURIComponent(u).includes('Toulouse') ? [{ strTeam: 'Toulouse', strTeamAlternate: 'Toulouse FC, TFC', idLeague: '4334', strBadge: 'https://x/t.png' }] : [] }), { status: 200 });
  if (u.includes('thesportsdb')) return new Response(JSON.stringify({ teams: [{ strTeam: 'Wigan Athletic', idLeague: '4396', strBadge: 'x' }, { strTeam: 'Paris SG', idLeague: '4334', strTeamAlternate: 'Paris Saint-Germain Football Club, PSG, County', strBadge: 'https://x/b.png' }] }), { status: 200 });
  throw new Error('fetch non mocké : ' + u);
};

const assert = require('assert');
const app = require('../server');
const { encode } = require('../lib/config');
(async () => {
  const srv = app.listen(0); const B = 'http://127.0.0.1:' + srv.address().port;
  const get = async p => { const r = await realFetch(B + p); return { s: r.status, t: await r.text() }; };
  const json = async p => JSON.parse((await get(p)).t);

  assert.equal((await get('/configure')).s, 200);
  assert.equal((await get('/admin')).s, 200);
  const teams = await json('/api/teams?league=ligue1');
  const psg = teams.find(t => t.name === 'Paris SG');
  assert.equal(teams.filter(t => /paris/i.test(t.name) && !/fc$/i.test(t.name)).length, 1, 'pas de doublon Paris SG / Paris Saint-Germain');
  await new Promise(r => setTimeout(r, 300)); // le worker de logos tourne en arrière-plan
  const teams2 = await json('/api/teams?league=ligue1');
  assert.equal(teams2.find(t => t.name === 'Toulouse FC').badge, 'https://x/t.png/tiny', 'logo trouvé par recherche');
  assert(!teams2.find(t => t.name === 'Olympique Lyonnais').badge, 'pas de mauvais logo');
  assert(!teams.find(t => t.name === 'Wigan Athletic'), 'équipes hors championnat filtrées');
  assert(psg && psg.aliases.includes('PSG') && !psg.aliases.includes('County') && !psg.aliases.some(a => /football club/i.test(a)), 'alias API filtrés');
  assert( teams.find(t => t.name === 'Olympique Lyonnais'), 'équipes API + secours');

  const cfg = encode({ teams: [{ n: 'Paris Saint-Germain', a: ['PSG'] }], leagues: ['ligue1'], perTeam: true, showAll: true });
  const m = await json(`/${cfg}/manifest.json`);
  assert.deepEqual(m.catalogs.map(c => c.id), ['vodfoot_mine', 'vodfoot_team_0', 'vodfoot_lg_ligue1', 'vodfoot_all']);
  assert.equal(m.behaviorHints.configurationRequired, false);
  const base = await json('/manifest.json');
  assert.equal(base.behaviorHints.configurationRequired, true);

  const mine = (await json(`/${cfg}/catalog/movie/vodfoot_mine.json`)).metas;
  assert.equal(mine.length, 1); assert(mine[0].name.includes('PSG vs Marseille | Résumé du match & buts'));
  const all = (await json(`/${cfg}/catalog/movie/vodfoot_all.json`)).metas;
  assert(all.length >= 2 && !all.some(x => x.name.includes('#shorts') || x.name.includes('Visite')), 'filtre replays');
  const srch = (await json(`/${cfg}/catalog/movie/vodfoot_all/search=lyon.json`)).metas;
  assert.equal(srch.length, 1);
  assert.equal((await json('/catalog/movie/vodfoot_all.json')).metas.length, all.length, 'route sans config');
  assert.equal((await json(`/${cfg}/catalog/movie/vodfoot_all/skip=1000.json`)).metas.length, 0);

  const meta = (await json(`/${cfg}/meta/movie/${encodeURIComponent('vodfoot:AAAAAAAAAAA')}.json`)).meta;
  assert.equal(meta.id, 'vodfoot:AAAAAAAAAAA'); assert(meta.poster.includes('AAAAAAAAAAA'));
  const st = (await json(`/${cfg}/stream/movie/vodfoot:AAAAAAAAAAA.json`)).streams;
  assert.equal(st[0].ytId, 'AAAAAAAAAAA');
  assert.equal((await get('/bad!!/manifest.json')).s, 400);

  const A = (p, o = {}) => realFetch(B + '/admin/api' + p, { ...o, headers: { 'x-admin-key': 'secret', 'content-type': 'application/json' } });
  assert.equal((await realFetch(B + '/admin/api/overview')).status, 401);
  const ov = await (await A('/overview')).json();
  assert(ov.sources.length >= 8 && ov.replays >= 2 && ov.installs === 1 && ov.topTeams[0][0] === 'Paris Saint-Germain');
  const add = await A('/sources', { method: 'POST', body: JSON.stringify({ name: 'Test', handle: 'testclub', league: 'custom' }) });
  assert.equal(add.status, 200);
  assert.equal((await A('/sources/custom%3Atestclub', { method: 'DELETE' })).status, 200);

  console.log('OK — tous les tests passent');
  srv.close(); process.exit(0);
})().catch(e => { console.error('ÉCHEC', e); process.exit(1); });
