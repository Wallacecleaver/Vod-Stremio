const leagues = require('../data/leagues.json');
const fallback = require('../data/teams.fallback.json');
const KEY = process.env.THESPORTSDB_KEY || '123';
const cache = new Map();

const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

function variants(name) {
  const out = new Set();
  const stripped = name.replace(/^(AFC|FC|AC|AS|SC|SS|US|RC|OGC|VfB|VfL|TSG|1\. FC|RB)\s+/i, '').replace(/\s+(FC|AFC|CF|SC|OSC|SCO|AC)$/i, '').trim();
  if (stripped && stripped !== name) out.add(stripped);
  return [...out];
}
// mots trop génériques pour servir d'alias seul (évite les faux positifs : « County », « United »…)
const GENERIC = new Set(['county', 'city', 'united', 'town', 'rovers', 'athletic', 'albion', 'wanderers', 'orient', 'borough', 'real', 'sporting', 'dons', 'posh']);
function aliasesFor(t) {
  const set = new Set();
  // le champ de l'API s'appelle strTeamAlternate (valeurs séparées par des virgules)
  String(t.strTeamAlternate || '').split(',').forEach(x => x.trim() && set.add(x.trim()));
  if (t.strTeamShort) set.add(t.strTeamShort);
  variants(t.strTeam).forEach(v => set.add(v));
  set.delete(t.strTeam);
  return [...set].filter(a => a.length >= 2 && !GENERIC.has(norm(a)) && !/football club$/i.test(a)).slice(0, 8);
}

async function leagueTeams(leagueId) {
  const L = leagues.find(l => l.id === leagueId);
  if (!L) return [];
  const hit = cache.get(leagueId);
  if (hit && Date.now() - hit.t < 864e5) return hit.v;
  const byKey = new Map();
  // L'API gratuite renvoie parfois les équipes d'un autre championnat pour un id donné :
  // on ne garde que les équipes qui déclarent bien ce championnat (idLeague, idLeague2…).
  const inLeague = t => ['idLeague', ...[2, 3, 4, 5, 6, 7].map(n => 'idLeague' + n)].some(k => String(t[k] || '') === L.tsdb);
  const urls = [
    `https://www.thesportsdb.com/api/v1/json/${KEY}/search_all_teams.php?l=${encodeURIComponent(L.tsdbName.replace(/ /g, '_'))}`,
    `https://www.thesportsdb.com/api/v1/json/${KEY}/lookup_all_teams.php?id=${L.tsdb}`,
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      for (const t of (j.teams || []).filter(inLeague)) {
        if (!t.strTeam) continue;
        byKey.set(norm(t.strTeam), { name: t.strTeam, aliases: aliasesFor(t), badge: t.strBadge ? t.strBadge + '/tiny' : null });
      }
      if (byKey.size) break;
    } catch (e) { /* essai suivant, puis liste de secours */ }
  }
  // complète avec la liste de secours (la version gratuite de l'API peut tronquer)
  for (const [name, ...al] of fallback[leagueId] || []) {
    const k = norm(name);
    if (!byKey.has(k)) byKey.set(k, { name, aliases: [...al, ...variants(name)], badge: null });
  }
  const v = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  cache.set(leagueId, { t: Date.now(), v });
  return v;
}

function matchTitle(title, team) {
  const t = ' ' + norm(title) + ' ';
  return [team.n, ...(team.a || [])].some(a => { const n = norm(a); return n.length >= 2 && t.includes(' ' + n + ' '); });
}

module.exports = { leagues, leagueTeams, matchTitle, norm };
