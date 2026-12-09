# Jeu d'apprentissage de la gestion de portefeuille

Application web locale, en français : le joueur gère un portefeuille avec de l'argent virtuel sur des cours réels (Yahoo Finance, Binance). Un bot de trading à règles sert de modèle (démo commentée) et d'adversaire (mode comparatif avec débrief rédigé par Claude).

Le plan validé de la V1 est dans `docs/plan-v1.md` : décisions, règles du moteur, architecture, jalons et critères de validation. Le lire avant toute modification.

L'état d'avancement est dans `docs/rapport-jalon-1.md` : ce qui est livré, les décisions prises, les limites connues, ce qui reste à faire et les pièges d'outillage. Le mettre à jour à la fin de chaque jalon.

## Notification sonore

Un hook dans `.claude/settings.json` joue un son Windows à la fin de chaque réponse (`Stop`) et quand une intervention est attendue (`Notification`, questions et validation de plan). Ne pas le retirer ; s'il ne se déclenche pas, ouvrir `/hooks` une fois pour recharger la configuration.

## Règles de travail

- **Tu es ton propre juge.** Une fonctionnalité n'est terminée que si ses tests passent, si elle a été utilisée dans l'application réelle, si son rendu a été regardé à l'écran (captures en 375, 768 et 1440 px), et si elle est utile et agréable pour un débutant.
- **Agents spécialisés.** Utiliser autant d'agents que nécessaire : développement en parallèle sur des modules indépendants, revue de code, sécurité, et un agent « joueur novice » qui parcourt l'application dans le navigateur. Relire leurs résultats avant de conclure.
- **Ambiguïtés.** Poser la question quand un choix de fonctionnalité ou de stack est réellement ambigu ; trancher seul les choix évidents et les signaler.
- **Charte graphique.** Elle est définie avec l'utilisateur et figée dans `DESIGN.md` et `apps/web/src/styles/tokens.css`. Aucune couleur brute dans les composants.

## Skills à utiliser

- Exposés dans la session : `dataviz` avant tout graphique, `claude-api` pour le débrief, `run` pour lancer l'application, `code-review` et `security-review` à chaque jalon.
- Présents sur le disque mais non exposés comme commandes : lire leur `SKILL.md` dans `~/.claude/skills/synced/*/<nom>/` et l'appliquer.
  - `impeccable` : cadrer chaque écran avant de le coder, puis critique, audit et finition.
  - `ui-ux-pro-max` : système de design et liste de contrôle avant livraison.
  - `agent-browser` : piloter l'application dans Chrome et faire les captures (`agent-browser skills get core`).
  - `security-audit` : revues de sécurité ciblées.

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
- Essais sans toucher aux données de l'utilisateur : serveur sur une copie de la base (`PORT=3101 DB_PATH=<copie> ALLOWED_ORIGINS=http://127.0.0.1:4173`) et interface en `vite preview` sur 4173 avec `API_TARGET=http://127.0.0.1:3101` (détail dans `docs/rapport-jalon-1.md`).

## Sécurité du serveur local

Le serveur n'écoute que sur 127.0.0.1, valide chaque message avec les schémas de `packages/protocol`, et n'accepte que les pages servies depuis `http://127.0.0.1:5173` ou `http://localhost:5173` (ajouter une origine avec la variable `ALLOWED_ORIGINS`). Il n'envoie jamais un cours postérieur au jour atteint par la partie : ne pas contourner `sessions/views.ts`.
