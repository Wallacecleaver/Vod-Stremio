// La config utilisateur est encodée dans l'URL : /<base64url(json)>/manifest.json
function normalize(c = {}) {
  const teams = (Array.isArray(c.teams) ? c.teams : []).slice(0, 40)
    .map(t => ({ n: String(t.n || t.name || '').slice(0, 60), a: (t.a || t.aliases || []).slice(0, 8).map(x => String(x).slice(0, 40)) }))
    .filter(t => t.n);
  return {
    teams,
    leagues: (Array.isArray(c.leagues) ? c.leagues : []).filter(x => typeof x === 'string').slice(0, 20),
    channels: (Array.isArray(c.channels) ? c.channels : []).map(x => String(x).slice(0, 120)).slice(0, 5),
    showAll: c.showAll !== false,
    perTeam: !!c.perTeam,
  };
}
function decode(str) {
  if (!str) return normalize({});
  try { return normalize(JSON.parse(Buffer.from(str, 'base64url').toString('utf8'))); } catch { return null; }
}
function encode(cfg) { return Buffer.from(JSON.stringify(cfg)).toString('base64url'); }
module.exports = { decode, encode, normalize };
