# Vod Foot — addon Stremio de rediffusions football

Catalogue Stremio de **résumés / rediffusions de matchs** de football, alimenté par les **chaînes YouTube officielles** (flux RSS, sans clé API). Page de configuration par équipes + dashboard d'administration.

## Fonctionnement
- **Sources** : flux RSS des chaînes YouTube (Premier League, LaLiga, Serie A, Bundesliga, Ligue 1, Champions League, diffuseurs…). Liste dans `data/sources.default.json`, modifiable depuis le dashboard.
- **Lecture** : stream `ytId` (lecteur YouTube intégré de Stremio) + lien « Ouvrir sur YouTube ».
- **Équipes** : liste via TheSportsDB (clé gratuite) avec liste de secours `data/teams.fallback.json`. Le matching se fait sur le titre de la vidéo (nom + alias).
- **Historique** : un flux RSS ne contient que ~15 vidéos par chaîne ; l'addon les accumule (120 jours, 4000 max) dans `DATA_DIR`. **Monte un volume persistant** sinon l'historique repart de zéro à chaque redéploiement.

## Lancer
```bash
cp .env.example .env   # puis éditer
npm install
ADMIN_PASSWORD=monmotdepasse npm start
```
- Config : `http://localhost:7000/configure`
- Dashboard : `http://localhost:7000/admin` (désactivé tant que `ADMIN_PASSWORD` n'est pas défini)

Stremio exige du **HTTPS** hors localhost (Caddy + DuckDNS, comme pour le reste de ton VPS).

## Docker / WDock
```bash
docker build -t vod-stremio .
docker run -d -p 7000:7000 -v vodfoot-data:/data -e ADMIN_PASSWORD=... -e BASE_URL=https://ton.domaine vod-stremio
```
> Vercel/serverless : écriture disque impossible (sources modifiées et historique perdus). Préfère le VPS.

## Limites connues
- Les handles YouTube par défaut ne sont **pas tous vérifiés** (notamment Ligue 1, Prime Video, Canal+) : le dashboard affiche ✓/✕ par source, corrige ou ajoute depuis la section « Ajouter une source ».
- Le matching par titre peut donner des faux positifs sur des noms courts (ex. « Inter » / « Inter Miami »).
- Ce sont des **résumés officiels** : les matchs complets en replay sont rarement publiés légalement sur YouTube.

## Tests
`npm test` (fetch externe mocké).
