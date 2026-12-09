const leagues = require('../data/leagues.json');
const fallback = require('../data/teams.fallback.json');
const store = require('./store');
const KEY = process.env.THESPORTSDB_KEY || '123';
// La clé gratuite est limitée en débit : un seul worker, 1 requête toutes les ~3 s, jamais bloquant.
const INTERVAL = process.env.TSDB_INTERVAL_MS !== undefined ? +process.env.TSDB_INTERVAL_MS : 3000;
const BACKOFF = process.env.TSDB_BACKOFF_MS !== undefined ? +process.env.TSDB_BACKOFF_MS : 60000;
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

// File d'attente des équipes sans logo, traitée lentement par un seul worker.
const queue = [];
const queued = new Set();
const attempts = {};
let working = false;

function enqueue(team, L) {
  const k = norm(team.name);
  if (team.badge || queued.has(k)) return;
  if (badges[k]) { team.badge = badges[k]; return; }
  if (k in badges) return; // déjà cherché sans succès
  queued.add(k); queue.push({ team, L, k });
  if (!working) work();
}

async function work() {
  working = true;
  while (queue.length) {
    const { team, L, k } = queue[0];
    const names = [team.name, ...team.aliases].filter((v, i, arr) => v && arr.indexOf(v) === i).slice(0, 3);
    const i = attempts[k] || 0;
    let wait = INTERVAL;
    try {
      const r = await fetch(`https://www.thesportsdb.com/api/v1/json/${KEY}/searchteams.php?t=${encodeURIComponent(names[i])}`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const hit = (j.teams || []).find(t => inLeague(t, L) && sameTeam(t, team) && t.strBadge);
      if (hit) { badges[k] = team.badge = hit.strBadge + '/tiny'; store.save('badges.json', badges); queue.shift(); queued.delete(k); }
      else if (i + 1 < names.length) attempts[k] = i + 1; // on essaiera un autre nom au tour suivant
      else { badges[k] = ''; store.save('badges.json', badges); queue.shift(); queued.delete(k); }
    } catch (e) {
      console.warn('logo', team.name, e.message);
      wait = BACKOFF; // limite de débit probable : on lève le pied, l'équipe reste en file
    }
    await sleep(wait);
  }
  working = false;
}

async function leagueTeams(leagueId) {
  const L = leagues.find(l => l.id === leagueId);
  if (!L) return [];
  const hit = cache.get(leagueId);
  if (hit && Date.now() - hit.t < hit.ttl) return hit.v;
  const byKey = new Map();
  const urls = [
    `https://www.thesportsdb.com/api/v1/json/${KEY}/search_all_teams.php?l=${encodeURIComponent(L.tsdbName.replace(/ /g, '_'))}`,
    `https://www.thesportsdb.com/api/v1/json/${KEY}/lookup_all_teams.php?id=${L.tsdb}`,
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      for (const t of (j.teams || []).filter(t => inLeague(t, L))) {
        if (!t.strTeam) continue;
        byKey.set(norm(t.strTeam), { name: t.strTeam, aliases: aliasesFor(t), badge: t.strBadge ? t.strBadge + '/tiny' : null });
      }
      if (byKey.size) break;
    } catch (e) { console.warn('liste équipes', leagueId, e.message); }
  }
  const apiOk = byKey.size > 0;
  const file = `teams-${leagueId}.json`;
  if (apiOk) store.save(file, [...byKey.values()]);
  else for (const t of store.load(file, [])) byKey.set(norm(t.name), t); // dernière liste valide connue
  // La version gratuite de l'API tronque la liste (~10 équipes) : on complète avec la liste de secours,
  // sans doublon (« Lens » de l'API = « RC Lens » du secours).
  const known = new Set();
  byKey.forEach(t => keysOf(t.name, t.aliases).forEach(k => known.add(k)));
  for (const [name, ...al] of fallback[leagueId] || []) {
    if ([...keysOf(name, al)].some(k => known.has(k))) continue;
    byKey.set(norm(name), { name, aliases: [...al, ...variants(name)], badge: null });
  }
  const v = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  v.forEach(t => enqueue(t, L));
  // si l'API n'a pas répondu, on ne garde pas ce résultat 24 h : nouvel essai dans 2 min
  cache.set(leagueId, { t: Date.now(), v, ttl: apiOk ? 864e5 : 12e4 });
  return v;
}

function matchTitle(title, team) {
  const t = ' ' + norm(title) + ' ';
  return [team.n, ...(team.a || [])].some(a => { const n = norm(a); return n.length >= 2 && t.includes(' ' + n + ' '); });
}

module.exports = { leagues, leagueTeams, matchTitle, norm };
