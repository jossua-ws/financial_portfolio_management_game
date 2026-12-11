# Jeu d'apprentissage de la gestion de portefeuille

Application web locale, en français : le joueur gère un portefeuille avec de l'argent virtuel sur des cours réels (Yahoo Finance, Binance). Un bot de trading à règles sert de modèle (démo commentée) et d'adversaire (mode comparatif avec débrief rédigé par Claude).

Le plan validé de la V1 est dans `docs/plan-v1.md` : décisions, règles du moteur, architecture, jalons et critères de validation. Le lire avant toute modification.

L'état d'avancement est dans `docs/rapport-jalon-2.md` (le plus récent : bot, démo, adversaire, débrief, réglages) et `docs/rapport-jalon-1.md` (moteur, données, replay) : ce qui est livré, les décisions prises, les limites connues, ce qui reste à faire et les pièges d'outillage. Écrire un rapport de ce type à la fin de chaque jalon.

## Notification sonore

Un hook dans `.claude/settings.json` joue un son à la fin de chaque réponse (`Stop`) et quand une intervention est attendue (`Notification`, questions et validation de plan). Ne pas le retirer.

- Sons choisis par l'utilisateur le 2026-12-09 : `.claude/sounds/goutte.wav` (fin de réponse) et `.claude/sounds/question.wav` (question, notification). Le hook les cherche dans le dossier du projet (`CLAUDE_PROJECT_DIR`), puis dans `~/.claude/sounds/` (copie de secours), et se rabat sinon sur un son de Windows.
- Le hook lance le lecteur dans un processus à part (`cmd /c start /b powershell …`) et rend la main aussitôt. Forme vérifiée le 2026-12-09 ; un lecteur lancé « détaché » depuis `node` reste muet (PowerShell s'arrête sans console).
- Chaque exécution écrit son résultat dans `%TEMP%\claude-sound-hook.txt` (« son joué » ou l'erreur, avec l'heure et le fichier joué) : le lire pour vérifier que le hook a tourné.
- Claude Code n'applique pas une modification de `.claude/settings.json` en cours de session : ouvrir `/hooks` une fois, ou relancer la session.
- Le même fichier et le dossier `sounds/` sont copiés dans le `.claude/` du dossier principal du dépôt (`../../` depuis ce worktree) : garder les deux identiques.

## Règles de travail

- **Tu es ton propre juge.** Une fonctionnalité n'est terminée que si ses tests passent, si elle a été utilisée dans l'application réelle, si son rendu a été regardé à l'écran (captures en 375, 768 et 1440 px), et si elle est utile et agréable pour un débutant.
- **Agents spécialisés.** Utiliser autant d'agents que nécessaire : développement en parallèle sur des modules indépendants, revue de code, sécurité, et un agent « joueur novice » qui parcourt l'application dans le navigateur. Relire leurs résultats avant de conclure.
- **Ambiguïtés.** Poser la question quand un choix de fonctionnalité ou de stack est réellement ambigu ; trancher seul les choix évidents et les signaler.
- **Charte graphique.** Elle est définie avec l'utilisateur et figée dans `DESIGN.md` et `apps/web/src/styles/tokens.css`. Aucune couleur brute dans les composants.

## Skills à utiliser

- Exposés dans la session : `dataviz` avant tout graphique, `claude-api` pour le débrief, `run` pour lancer l'application, `code-review` et `security-review` à chaque jalon, `graphify` pour le graphe du projet.
- Présents sur le disque mais non exposés comme commandes : lire leur `SKILL.md` dans `~/.claude/skills/synced/*/<nom>/` et l'appliquer.
  - `impeccable` : cadrer chaque écran avant de le coder, puis critique, audit et finition.
  - `ui-ux-pro-max` : système de design et liste de contrôle avant livraison.
  - `agent-browser` : piloter l'application dans Chrome et faire les captures (`agent-browser skills get core`).
  - `security-audit` : revues de sécurité ciblées.

## Graphe du projet (`graphify-out/`)

Le dossier `graphify-out/` contient le graphe de connaissances du projet, produit par graphify (installé avec `uv tool install graphifyy`, skill `/graphify`). Il doit exister et rester à jour : c'est une demande de l'utilisateur.

- **S'en servir** : avant de répondre à une question d'architecture ou de chercher où se trouve quelque chose, lire `graphify-out/GRAPH_REPORT.md` ou interroger le graphe (`graphify query "…"`, `graphify explain "X"`, `graphify callers NOM`), plutôt que de relire les fichiers un par un.
- **Avant chaque commit** : lancer `PYTHONHASHSEED=0 GRAPHIFY_MAX_WORKERS=2 graphify update .` depuis la racine du worktree (analyse locale du code, sans IA ; ajouter `--force` après une suppression de code), puis inclure `graphify-out/` dans le commit. Les hooks git de graphify ne font pas ce travail ici : ils s'arrêtent volontairement dans un worktree lié.
- **Quand un document change** (`CLAUDE.md`, `PRODUCT.md`, `DESIGN.md`, `docs/*.md`) : ni `graphify update` ni les hooks ne relisent les documents ; relancer le skill en mode mise à jour (`/graphify . --update`) à la fin du jalon.
- **Ne jamais lancer** `graphify extract`, `graphify label`, ni `graphify cluster-only` sans `--no-label` : ces commandes détectent `ANTHROPIC_API_KEY` dans l'environnement et la dépenseraient. Le passage sur les documents se fait par le skill, dans la session.
- **Dans git** : `graph.json`, `GRAPH_REPORT.md`, `graph.html` et `.graphify_labels.json` sont versionnés ; le cache et les fichiers propres au poste sont ignorés (voir `.gitignore`). Les dossiers à ne pas analyser sont dans `.graphifyignore`.

## Git

- Tout le travail se fait sur la branche `v1`, dans ce worktree. `main` reste intact jusqu'à ce que l'utilisateur fusionne.
- Un commit local à la fin de chaque jalon validé. Jamais de push.

## Stack et conventions

- Tout TypeScript, monorepo npm workspaces : `packages/engine` (moteur pur), `packages/protocol` (schémas Zod), `apps/server` (Fastify, WebSocket, `node:sqlite`), `apps/web` (React, Vite, Tailwind). Pas de Python, donc pas de uv.
- Interface en français, au tutoiement. Code, identifiants et commentaires en anglais.
- Le chemin du projet contient des espaces et des parenthèses : utiliser `fileURLToPath(import.meta.url)`, jamais `new URL(...).pathname`.
- Les tests ne font aucun appel réseau : ils lisent des réponses enregistrées.

## Commandes

- `npm install` : installer les dépendances.
- `npm run dev` : serveur de jeu (127.0.0.1:3001) et interface (http://127.0.0.1:5173). Sous Windows, si l'arrêt laisse des processus `node` actifs, les arrêter par PID (`netstat -ano | grep LISTENING`).
- `npm test` : tests du moteur et du serveur, puis de l'interface.
- `npm run typecheck` : vérification des types des quatre modules.
- `npm run data:prefetch -w @portfolio-game/server` : remplir le cache des cours (ajouter `-- --refresh` après une division d'action).
- `npm run data:check -w @portfolio-game/server` : vérifier que Yahoo Finance et Binance répondent.
- `npm run data:reset-game -w @portfolio-game/server` : effacer parties et porte-monnaie en gardant les cours (serveur arrêté). Ne jamais le lancer sur la base de l'utilisateur sans son accord : elle contient ses parties.
- `npm run bot:calibrate -w @portfolio-game/server -- [--periods=40] [--seed=1] [--details]` : faire jouer les trois profils du bot sur les périodes proposées et sur des parties rapides tirées au hasard, et afficher le tableau comparatif (lit les cours, n'écrit rien).
- Essais sans toucher aux données de l'utilisateur : serveur sur une copie de la base (`PORT=3101 DB_PATH=<copie> SECRETS_PATH=<fichier temporaire> ALLOWED_ORIGINS=http://127.0.0.1:4173`) et interface en `vite preview` sur 4173 avec `API_TARGET=http://127.0.0.1:3101` (détail dans `docs/rapport-jalon-1.md`).

### Quand l'utilisateur a lancé `npm run dev`

Son serveur tourne en mode rechargement (`tsx watch`) sur ce worktree et sur sa vraie base `data/app.db` : il relit chaque fichier modifié sous `apps/server/src` et `packages/`, et applique aussitôt toute nouvelle migration à sa base. En conséquence :

- tout chantier du serveur qui touche au schéma de la base, ou qui dure, se développe dans une copie de travail (`apps/server/.work/`) et ne s'installe dans `apps/server/src` qu'une fois les tests au vert ; une petite correction sans changement de schéma peut se faire sur place, en gardant chaque enregistrement cohérent ;
- une migration n'est écrite dans `apps/server/src/db/migrations/` que dans sa forme définitive, et n'est plus jamais modifiée ni renumérotée ensuite (001 à 004 sont appliquées chez l'utilisateur) ;
- faire une copie de la base avant d'installer une migration (`VACUUM INTO`, en lecture seule) ;
- la clé API éventuelle vit dans `data/secrets.json`, hors de la base : ne jamais créer ni lire ce fichier pendant un essai (`SECRETS_PATH` vers un fichier temporaire).

## Sécurité du serveur local

Le serveur n'écoute que sur 127.0.0.1, valide chaque message avec les schémas de `packages/protocol`, et n'accepte que les pages servies depuis `http://127.0.0.1:5173` ou `http://localhost:5173` (ajouter une origine avec la variable `ALLOWED_ORIGINS`). Il n'envoie jamais un cours postérieur au jour atteint par la partie : ne pas contourner `sessions/views.ts`. Du bot adverse, il n'envoie pendant la partie que la valeur de son portefeuille pour les jours déjà joués ; ses ordres, ses positions et ses fiches ne partent qu'avec le résultat.

L'intelligence artificielle est facultative et désactivée par défaut : l'application doit rester entièrement utilisable sans clé API (demande de l'utilisateur). En conséquence :

- aucune requête ne part vers un fournisseur tant que le joueur n'a pas activé l'IA dans les réglages ; `ai.client()` (`apps/server/src/ai/service.ts`) est le seul passage ;
- la clé vit dans `data/secrets.json`, hors de la base, et n'est jamais renvoyée au navigateur, écrite dans un journal ni mise dans une invite ;
- une clé ne part que vers l'adresse pour laquelle elle a été saisie (pas de redirection suivie, pas d'en-tête ambiant, la changer d'adresse l'efface) ;
- l'invite du débrief ne contient que des faits de la partie calculés par le serveur ; le texte reçu est borné, validé, puis affiché comme du texte brut.
