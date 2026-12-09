const leagues = require('../data/leagues.json');
const fallback = require('../data/teams.fallback.json');
const store = require('./store');
const KEY = process.env.THESPORTSDB_KEY || '123';
const THROTTLE = process.env.TSDB_THROTTLE_MS !== undefined ? +process.env.TSDB_THROTTLE_MS : 250; // la clé gratuite est limitée en débit
const BADGE_BUDGET = process.env.TSDB_BADGE_BUDGET_MS !== undefined ? +process.env.TSDB_BADGE_BUDGET_MS : 8000;
const cache = new Map();
const badges = store.load('badges.json', {}); // norm(nom) -> url du logo, '' = introuvable
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

// L'API gratuite renvoie parfois les équipes d'un autre championnat pour un id donné :
// on ne garde que les équipes qui déclarent bien ce championnat (idLeague, idLeague2…).
const inLeague = (t, L) => ['idLeague', 'idLeague2', 'idLeague3', 'idLeague4', 'idLeague5', 'idLeague6', 'idLeague7'].some(k => String(t[k] || '') === L.tsdb);
const keysOf = (name, aliases) => new Set([name, ...(aliases || [])].map(norm).filter(Boolean));
function sameTeam(hit, team) {
  const a = keysOf(hit.strTeam, String(hit.strTeamAlternate || '').split(',').concat(hit.strTeamShort || ''));
  const b = keysOf(team.name, team.aliases);
  return [...a].some(k => b.has(k));
}

// Cherche le logo d'une équipe via searchteams.php. undefined = échec temporaire (on réessaiera), '' = vraiment introuvable.
async function findBadge(team, L) {
  const names = [team.name, ...team.aliases].filter((v, i, arr) => v && arr.indexOf(v) === i).slice(0, 3);
  let failed = false;
  for (const n of names) {
    try {
      const r = await fetch(`https://www.thesportsdb.com/api/v1/json/${KEY}/searchteams.php?t=${encodeURIComponent(n)}`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) { failed = true; } else {
        const j = await r.json();
        const hit = (j.teams || []).find(t => inLeague(t, L) && sameTeam(t, team) && t.strBadge);
        if (hit) return hit.strBadge + '/tiny';
      }
    } catch { failed = true; }
    if (THROTTLE) await sleep(THROTTLE);
  }
  return failed ? undefined : '';
}

async function enrichBadges(list, L) {
  const todo = [];
  for (const t of list) {
    if (t.badge) continue;
    const k = norm(t.name);
    if (badges[k]) t.badge = badges[k];
    else if (!(k in badges)) todo.push(t);
  }
  if (!todo.length) return;
  const run = (async () => {
    for (const t of todo) {
      const b = await findBadge(t, L);
      if (b === undefined) continue;
      badges[norm(t.name)] = b;
      if (b) t.badge = b;
      store.save('badges.json', badges);
    }
  })().catch(() => {});
  await Promise.race([run, sleep(BADGE_BUDGET)]); // le reste continue en arrière-plan, visible au prochain chargement
}

async function leagueTeams(leagueId) {
  const L = leagues.find(l => l.id === leagueId);
  if (!L) return [];
  const hit = cache.get(leagueId);
  if (hit && Date.now() - hit.t < 864e5) return hit.v;
  const byKey = new Map();
  const urls = [
    `https://www.thesportsdb.com/api/v1/json/${KEY}/search_all_teams.php?l=${encodeURIComponent(L.tsdbName.replace(/ /g, '_'))}`,
    `https://www.thesportsdb.com/api/v1/json/${KEY}/lookup_all_teams.php?id=${L.tsdb}`,
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      for (const t of (j.teams || []).filter(t => inLeague(t, L))) {
        if (!t.strTeam) continue;
        byKey.set(norm(t.strTeam), { name: t.strTeam, aliases: aliasesFor(t), badge: t.strBadge ? t.strBadge + '/tiny' : null });
      }
      if (byKey.size) break;
    } catch (e) { /* essai suivant, puis liste de secours */ }
  }
  // La version gratuite de l'API tronque la liste (~10 équipes) : on complète avec la liste de secours,
  // sans doublon (« Lens » de l'API = « RC Lens » du secours).
  const known = new Set();
  byKey.forEach(t => keysOf(t.name, t.aliases).forEach(k => known.add(k)));
  for (const [name, ...al] of fallback[leagueId] || []) {
    if ([...keysOf(name, al)].some(k => known.has(k))) continue;
    byKey.set(norm(name), { name, aliases: [...al, ...variants(name)], badge: null });
  }
  const v = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  await enrichBadges(v, L);
  cache.set(leagueId, { t: Date.now(), v });
  return v;
}

function matchTitle(title, team) {
  const t = ' ' + norm(title) + ' ';
  return [team.n, ...(team.a || [])].some(a => { const n = norm(a); return n.length >= 2 && t.includes(' ' + n + ' '); });
}

module.exports = { leagues, leagueTeams, matchTitle, norm };
