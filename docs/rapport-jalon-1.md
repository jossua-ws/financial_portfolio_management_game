# Rapport d'avancement — Jalon 1 et lot de modifications après revue

État au 9 décembre 2026. Ce document permet de reprendre le travail sans relire l'historique : ce qui existe, comment c'est construit, ce qui a été décidé, ce qui reste.

À lire avec `docs/plan-v1.md` (plan validé de la V1), `CLAUDE.md` (règles de travail), `PRODUCT.md` et `DESIGN.md` (produit et charte graphique).

## 1. Où on en est

| Étape | État |
|---|---|
| Étape 0 — plan, règles, hook sonore, charte graphique A « Salle de marché » | Faite, commit `a58c709` |
| Jalon 1 — moteur, porte-monnaie, replay jouable | Fait, commit `52bd211` |
| Lot après revue du jalon 1 — navigation, accueil, partie libre, partie rapide, effacement, écran de partie fixe | Fait, dans le commit qui contient ce rapport |
| Jalon 2 — bot, démo commentée, mode comparatif, débrief | À faire |
| Jalon 3 — défis, période mystère, XP, badges | À faire |
| Jalon 4 — mode live | À faire |

Tout le travail est sur la branche `v1`. `main` est vide. Le code vit dans le worktree `.claude/worktrees/v1` (choix de l'utilisateur) ; après fusion dans `main`, il sera à la racine du projet.

## 2. Lancer et vérifier

```
npm install
npm run dev          # serveur 127.0.0.1:3001 + interface http://127.0.0.1:5173
npm test             # 733 tests moteur et serveur, puis 56 tests d'interface
npm run typecheck    # les quatre modules
```

Autres commandes (dans `apps/server`, via `-w @portfolio-game/server`) :

- `data:prefetch` remplit le cache des cours ; `-- --refresh` après une division d'action.
- `data:check` vérifie que Yahoo Finance et Binance répondent pour les 26 séries.
- `data:reset-game` efface parties et porte-monnaie en gardant les cours (serveur arrêté).

Variables d'environnement : `PORT`, `DB_PATH` (autre fichier de base), `ALLOWED_ORIGINS` (origines supplémentaires, adresses locales uniquement) pour le serveur ; `API_TARGET` pour pointer l'interface vers une autre instance locale du serveur.

**Instance de test sans toucher aux données du joueur** : copier la base avec `VACUUM INTO`, lancer le serveur avec `PORT=3101 DB_PATH=<copie> ALLOWED_ORIGINS=http://127.0.0.1:4173`, construire l'interface puis `API_TARGET=http://127.0.0.1:3101 npx vite preview --port 4173 --strictPort` depuis `apps/web`.

Le cache des cours (`data/app.db`, ignoré par git, environ 10 Mo) n'est pas dans le dépôt : sur un nouveau poste, lancer `data:prefetch` une fois (quelques minutes, connexion requise).

## 3. Architecture

Monorepo npm workspaces, tout en TypeScript 7 strict.

| Module | Rôle |
|---|---|
| `packages/engine` | Moteur pur et déterministe, sans réseau ni disque : ordres, exécutions, comptabilité multi-devises, session (réducteur de commandes), métriques, porte-monnaie (journal), construction d'un scénario |
| `packages/protocol` | Contrat entre serveur et interface : schémas Zod pour tout ce qui entre, types pour tout ce qui sort |
| `apps/server` | Fastify 5 + WebSocket, SQLite (`node:sqlite`). Cours (Yahoo, Binance), cache, parties, porte-monnaie |
| `apps/web` | React 19 + Vite 8 + Tailwind 4 + zustand, graphiques lightweight-charts 5 |

Principes à ne pas casser :

- **Le serveur fait autorité.** Il n'envoie jamais un cours, un taux ou un point de courbe postérieur au jour atteint (`apps/server/src/sessions/views.ts`, vérifié par `sessions/leak.test.ts`).
- **Une partie est un réducteur déterministe** : instantané figé du scénario + journal de commandes. Chaque commande porte un `cmdId` et n'est jamais appliquée deux fois.
- **Le client cadence le temps** : il envoie `advance`, attend la réponse, puis programme le jour suivant.
- **L'argent du joueur est en euros** ; les prix restent dans la devise de cotation ; un seul taux EUR/USD par jour, reporté quand le marché des changes est fermé.

Fichiers les plus importants : `engine/src/fills.ts` (exécution des ordres), `engine/src/orders.ts` (validation), `engine/src/session.ts`, `engine/src/scenario/build.ts`, `server/src/sessions/manager.ts`, `server/src/sessions/newGame.ts` (partie libre et rapide), `server/src/data/barCache.ts`, `server/src/data/availability.ts` (dates jouables), `server/src/security/origin.ts`, `web/src/stores/game.ts`, `web/src/lib/socket.ts`.

Base SQLite : `instruments`, `bars_daily`, `fetch_log` (cours) ; `sessions`, `session_scenarios`, `commands`, `results`, `wallet_ledger` (jeu). Migrations numérotées dans `apps/server/src/db/migrations/` : déposer un fichier `NNN_nom.sql` suffit.

API : `GET /api/health`, `/api/universe`, `/api/presets`, `/api/wallet`, `/api/sessions`, `/api/sessions/:id`, `/api/sessions/:id/result` ; `POST /api/wallet/topup`, `/api/sessions` ; `DELETE /api/sessions/:id` ; WebSocket `/ws` (`hello`, `advance`, `place`, `cancel`, `finish`).

## 4. Fonctionnalités livrées

**Porte-monnaie**
- Compte fictif unique, 10 000 € offerts au premier démarrage, rechargeable hors partie.
- Fenêtre rapide depuis le montant en haut à droite (solde, argent en jeu, recharge), et page complète avec l'historique.
- Distinction entre ce que le joueur a versé et ce que son compte vaut.

**Lancer une partie**
- Partie rapide en un clic : 6 mois et trois actifs tirés au hasard (une action française, une américaine, une crypto si elle existait).
- Trois périodes proposées : Krach Covid 2020, Marché baissier 2022, Rallye de l'IA 2023.
- Partie libre : date de début, durée (1, 3, 6 ou 12 mois), 1 à 6 actifs parmi 25, mise. Seuls les actifs disponibles à la date choisie sont sélectionnables. Les cours absents du cache sont téléchargés au lancement.
- Une seule partie active à la fois.

**Jouer**
- Ordres au marché (en euros ou en quantité), limite, stop-loss, objectif de gain ; « Protéger » une position ; vente de 25 %, 50 % ou tout ; annulation.
- Exécution à l'ouverture du prochain jour coté ; frais de 0,1 %.
- Lecture, pause, jour suivant, vitesses ×1, ×2, ×5 ; pause automatique expliquée quand un ordre s'exécute.
- Graphique en chandeliers avec repères d'achat et de vente et niveaux des ordres ; courbe de valeur du portefeuille.
- Partie gauche fixe (actifs, cours, graphiques), colonne de droite défilante.
- Reprise au même jour après rechargement de la page ou redémarrage du serveur ; reconnexion automatique.
- « Terminer la partie » (encaisse le résultat) et « Arrêter et effacer » (mise rendue en entier, partie retirée de l'historique).

**Après la partie**
- Page de résultat : montant final, décomposition du gain ou de la perte, frais compris, métriques, courbe, ordres exécutés.
- Page « Mes parties » : partie en cours et parties terminées.

## 5. Décisions prises

| Sujet | Décision | Raison |
|---|---|---|
| Exécution des ordres au marché | Ouverture du jour coté suivant | Les bourses ne ferment pas à la même heure : exécuter à la clôture du jour affiché permettrait d'acheter en connaissant déjà une clôture plus tardive |
| Stop-loss et objectif de gain le même jour | Le stop-loss l'emporte | Hypothèse prudente, standard |
| Hausse et baisse | Sarcelle `#26A69A` et corail `#EF5350`, avec signe et flèche | Le vert et le rouge classiques se distinguent mal pour les daltoniens (mesuré) |
| Gains affichés | Frais compris partout | Le joueur novice ne retrouvait pas ses comptes |
| Achat minimal | 1 € | Évite des positions de quelques centimes |
| Effacer une partie | Mise rendue en entier, journal conservé (ligne de mise + ligne de remboursement) | Choix de l'utilisateur |
| Trou EUR/USD d'août 2008 chez Yahoo | Report du taux autorisé plus longtemps sur cette période précise | Sans cela, toute partie traversant août 2008 échoue |
| Cours aberrants d'un fournisseur | Refusés à la construction du scénario ; une partie dont la valeur devient non finie est annulée et la mise rendue | Une partie doit toujours pouvoir se terminer |
| Origines acceptées par le serveur | Liste exacte (`127.0.0.1:5173`, `localhost:5173`) | Une page d'un autre port local ne doit pas pouvoir agir sur le jeu |
| Actualités | Non intégrées | Yahoo ne fournit que les actualités du jour ; les sources datées gratuites sont hors sujet |
| Emplacement du code | Worktree `.claude/worktrees/v1` | Choix de l'utilisateur |

Écarts par rapport au plan : les tables `fills` et `equity_points` n'existent pas (ces données sont dans l'état de la partie et dans `results`) ; le skill `security-review` n'a pas pu tourner faute de dépôt distant au moment de la revue, remplacé par `security-audit`.

## 6. Qualité

- Tests : 733 pour le moteur et le serveur (dont identité comptable sur 300 scénarios aléatoires, déterminisme, test de fuite des cours futurs), 56 pour l'interface. Aucun test n'utilise le réseau ni l'horloge réelle.
- Revue de code du jalon 1 : six défauts, corrigés avec tests.
- Revue de sécurité du jalon 1 : rien de critique, d'élevé ni de moyen ; six points bas ou informatifs, corrigés.
- Test d'usage par un agent « joueur novice » : deux parties complètes sans blocage ; quatorze remarques corrigées.
- Le lot après revue a été joué sur le vrai serveur (copie de la base) mais n'a pas encore eu de revue de code ni de revue de sécurité dédiées : à faire au début du jalon 2.

## 7. Limites connues et dette

1. **Dernier jour jouable** : Yahoo publie la clôture de la dernière séance avec retard ; sur une partie qui se termine hier, une action française peut apparaître « Fermé » ce jour-là. Piste : reculer `latestEnd` d'un jour (`data/availability.ts`).
2. **Titres longs sur téléphone** : `SessionView` n'a ni `kind` ni titre court ; la barre de partie affiche le titre complet d'une partie libre ou rapide sur trois lignes.
3. **Parties effacées dans l'historique du porte-monnaie** : les lignes ne peuvent plus nommer la partie (elle n'existe plus).
4. **Partie gauche fixe** : active à partir de 640 px de hauteur ; à 1280×640 elle défile encore d'une trentaine de pixels.
5. **Attente de téléchargement** : l'état d'attente et l'erreur `scenario_unavailable` n'ont été vus que sur données d'exemple.
6. **Résultat** : `SessionResultResponse` ne contient pas les positions finales ; l'interface les reconstitue à partir des exécutions.
7. **Ordres clos** : `AccountView` ne les contient pas ; la raison d'une annulation est perdue après rechargement.
8. **Objectif de gain sous le prix d'achat** : accepté sans avertissement.
9. **Divisions d'actions** : le cache garde les cours tels qu'ajustés le jour du téléchargement ; après une division, lancer `data:prefetch -- --refresh`. Rien ne le détecte.
10. **Dividendes** : non versés.
11. **File d'appels** : une redirection refusée est retentée cinq fois avant l'erreur (environ 15 s).
12. **Constantes du protocole** : `CUSTOM_GAME_MONTHS` et ses voisines vivent dans un module qui importe Zod ; l'interface les recopie dans `lib/newGame.ts`.
13. **Dates** : « 1 mars » au lieu de « 1er mars ».
14. **Accès Yahoo non officiel** : isolé dans `data/yahoo.ts` ; usage personnel, pas commercial.

## 8. Reste à faire

**Jalon 2 — bot, démo, comparatif, débrief**
- Indicateurs (moyennes mobiles, RSI, ATR) et stratégie à règles, trois profils (Prudent, Équilibré, Agressif) calibrés par un script.
- Fiches de décision ; démo commentée avec pause à chaque fiche.
- Bot joué en parallèle du joueur par le même réducteur ; courbe fantôme (une valeur par jour déjà joué, jamais la suite).
- Débrief : détecteurs d'erreurs, puis Claude (`claude-opus-5-5`, sortie structurée, effort `medium`), avec repli par règles. `@anthropic-ai/sdk` est déjà déclaré mais pas encore utilisé.
- Reportés du jalon 1 : comparer le résultat à une simple conservation des actifs ; tirer des leçons sur la page de résultat.
- Tests prévus : décisions du bot identiques sur série tronquée et complète ; aucun message ne contient d'ordre du bot ni de point fantôme futur.

**Jalon 3 — gamification**
- Défis historiques (Krach Covid, Crise 2008-2009, Marché baissier 2022, Hiver crypto, Rallye de l'IA) avec quelques repères datés rédigés à la main.
- Période mystère : tirage par graine, « Jour N », « Actif A », base 100, calendrier commun, test de fuite.
- XP et niveaux (déblocage des bots et des défis), badges, scores. L'XP d'un défi historique n'est gagnée qu'à la première tentative.

**Jalon 4 — mode live**
- Cours du moment par interrogation régulière, horaires de marché, rattrapage au démarrage, divisions d'actions.
- Actualités Yahoo du jour.

## 9. Outillage et pièges

- **Skills** : `dataviz`, `claude-api`, `run`, `code-review` sont invocables. `impeccable`, `ui-ux-pro-max`, `agent-browser`, `security-audit` sont sur le disque dans `~/.claude/skills/synced/*/<nom>/` : lire leur `SKILL.md` et l'appliquer. Le moteur d'`impeccable` est installé (téléchargement autorisé par l'utilisateur) ; le lancer depuis `apps/web`.
- **Agents** : dossiers disjoints, pas de `npm install`, pas de commit ; un seul `npm install` à la fois. Travailler sur une copie du code ou de la base quand l'utilisateur a l'application ouverte.
- **Worktree isolé** : lancer chaque commande git seule ; `agent-browser eval` est refusé, utiliser `read` ou `snapshot`.
- **Windows** : arrêter `npm run dev` peut laisser des processus `node` ; les arrêter par PID. Vite 8 refuse un second serveur de développement sur le même projet.
- **Mémoire** : la machine a manqué de mémoire pendant le travail (2,8 Go libres sur 15,6) ; limiter les agents et les navigateurs en parallèle, lancer Vitest avec `--maxWorkers=2`.
- **Hook sonore** : `.claude/settings.json` ; s'il ne se déclenche pas, ouvrir `/hooks` une fois.
