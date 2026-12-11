# Plan — Jeu d'apprentissage de la gestion de portefeuille (V1)

## Contexte

Le dépôt est vide : on construit de zéro une application web locale, en français, où le joueur apprend à gérer un portefeuille avec de l'argent virtuel sur des cours réels. Un bot de trading (inspiré du bot Grok sur Hyperliquid : il décide seul et justifie chaque décision) sert de modèle dans un tutoriel et d'adversaire dans un mode comparatif. Le multijoueur viendra plus tard ; l'architecture ne doit pas le bloquer, mais rien de multijoueur n'est construit maintenant.

La V1 est livrée en une étape de préparation puis 4 jalons jouables, chacun vérifié, commité en local, puis testé par toi avant le suivant.

## Décisions validées avec toi

| Sujet | Décision |
|---|---|
| Actifs | Actions (CAC 40 + US) et crypto |
| Temporalité | Replay historique accéléré **et** temps réel (live) |
| Mécaniques | Ordres au marché, limite, stop-loss, take-profit, frais simulés. Pas de levier ni de vente à découvert |
| Bot | Décisions par règles déterministes ; Claude rédige le débrief. Trois profils : Prudent, Équilibré, Agressif, débloqués avec les niveaux |
| Tutoriel | Démo commentée : on regarde le bot trader, pause à chaque décision avec une fiche explicative |
| Mode comparatif | Le joueur joue, le bot joue la même période en parallèle ; correction uniquement au débrief de fin de partie |
| Courbe du bot | Visible en direct pendant la partie (« fantôme ») ; ses ordres restent cachés jusqu'au débrief |
| Bot en live | Aucun : le live est un portefeuille d'entraînement libre |
| Replay | Défis historiques à période visible **et** défis « période mystère » (dates masquées, actifs anonymisés, révélés au débrief) |
| Devises | Prix affichés dans la devise d'origine (USD pour actions US et crypto) ; portefeuille valorisé en euros, effet de change visible |
| Porte-monnaie | Compte unique fictif, consultable et rechargeable hors partie ; le live l'investit directement, une partie en replay y prélève une mise |
| Gamification | Score face au bot, défis scénarisés, niveaux/XP, badges |
| Comptes | Local, un seul profil, pas de compte |
| Données | Gratuites sans clé : Yahoo Finance (actions, change) et Binance (crypto) |
| Stack | Tout TypeScript : React + Vite, serveur Node + WebSocket, SQLite. **uv n'est pas utilisé** : il ne gère que du Python et le projet n'en contient pas |
| Style | Sombre, type plateforme de trading ; charte graphique à valider ensemble parmi deux propositions |
| Notification sonore | Hook versionné dans le projet (fin de réponse, demande d'autorisation, question), documenté dans CLAUDE.md |
| Git | Nouvelle branche `v1` dans un worktree séparé ; `main` reste intact ; un commit local par jalon, jamais de push |
| Livraison | 4 jalons validés |

## Choix par défaut que j'ai pris (dis-moi si l'un te gêne)

- 10 000 € offerts à la création du porte-monnaie ; mise par défaut de 10 000 € par partie ; frais 0,1 % par ordre, identiques pour tous les actifs ; quantités fractionnaires ; achat saisi en montant en euros ou en quantité.
- Univers de 25 actifs : 10 du CAC 40 (LVMH, TotalEnergies, Airbus, Sanofi, BNP Paribas, L'Oréal, Schneider, Air Liquide, Hermès, Capgemini), 10 US (Apple, Microsoft, Nvidia, Amazon, Alphabet, Meta, Tesla, JPMorgan, Coca-Cola, Disney), 5 crypto (BTC, ETH, SOL, BNB, XRP).
- Replay en bougies journalières : une partie couvre 3 à 12 mois rejoués en 3 à 8 minutes, avec pause, pas à pas et vitesses.
- Prix ajustés des divisions d'actions (ce sont ceux qu'affichent les graphiques habituels) ; les dividendes ne sont pas versés.
- Pas d'XP en mode live. Sur un défi historique, l'XP n'est gagnée qu'à la première tentative ; les suivantes ne comptent que pour le score.
- Débrief par `claude-opus-5-5`, de l'ordre de 0,10 $ par partie, modèle modifiable par variable d'environnement. Ta clé `ANTHROPIC_API_KEY` est déjà définie.
- Interface au tutoiement ; code en anglais ; mention « jeu pédagogique, pas un conseil en investissement ».

## Ma façon de travailler sur ce projet

- **Je suis mon propre juge.** Une fonctionnalité n'est terminée que si : ses tests passent ; je l'ai utilisée dans l'application réelle ; je l'ai regardée rendue à l'écran (captures en 375, 768 et 1440 px) ; et elle est utile et agréable pour un débutant. Pour ce dernier point, un agent indépendant joue le rôle d'un joueur novice dans le navigateur et rapporte ce qui le bloque ou l'ennuie ; je corrige avant de te présenter le jalon.
- **Agents spécialisés.** À chaque jalon : agents de développement en parallèle sur des modules indépendants (moteur, données, interface), agent de revue de code, agent de sécurité, agent « joueur novice ». Je relis moi-même leurs résultats et les captures avant de conclure.
- **Skills.**
  - Disponibles dans la session : `dataviz` (avant tout graphique), `claude-api` (débrief), `run` (lancer et piloter l'application), `code-review` et `security-review` (à chaque jalon), `update-config` (hook sonore).
  - Présents sur ton disque mais non exposés à cette session : `impeccable`, `ui-ux-pro-max`, `agent-browser`, `security-audit`. Je lis leurs fichiers d'instructions et je les applique : `impeccable` pour cadrer chaque écran avant de le coder puis le critiquer, l'auditer et le peaufiner ; `ui-ux-pro-max` pour le système de design et sa liste de contrôle avant livraison ; `agent-browser` (installé, avec Chrome) pour piloter l'application et faire les captures ; `security-audit` pour les revues ciblées.
  - `grill-me` n'existe pas sur le poste.

## Étape 0 — Préparation (avant tout code d'application)

1. **Worktree** : créer la branche `v1` dans un worktree séparé ; tout le travail s'y fait. Je t'indique le dossier exact pour que tu puisses y lancer l'application.
2. **CLAUDE.md et hook sonore** : CLAUDE.md reprend les règles de travail ci-dessus et les commandes du projet. Le hook est écrit avec le skill `update-config` dans `.claude/settings.json` (événements de fin de réponse et de demande d'attention), commité sur `v1` et copié dans le dossier principal pour que la session en cours le charge. Je vérifie que le son se joue avant de continuer.
3. **Charte graphique** : je construis une page d'aperçu qui applique les deux propositions ci-dessous à un mini-écran de partie (graphique, ticket d'ordre, portefeuille, barre d'XP, badge). Tu choisis ou tu ajustes ; la charte retenue est figée dans `DESIGN.md` et dans des variables CSS, et aucun écran n'est codé avant ta validation.

### Les deux propositions de charte

Communs aux deux : police Inter avec chiffres alignés, icônes SVG (pas d'émojis), hausse en sarcelle `#26A69A` et baisse en corail `#EF5350`. Cette paire passe le validateur de `dataviz` pour les daltoniens, contrairement au vert et au rouge classiques ; elle est toujours doublée d'un signe et d'une flèche. Les contrastes de texte ci-dessous sont calculés, pas estimés.

| Rôle | A — « Salle de marché » | B — « Or et violet » |
|---|---|---|
| Esprit | Bleu nuit, sobre, professionnel | Ardoise, plus chaleureux, plus « jeu » |
| Fond de page | `#020617` | `#0F172A` |
| Cartes | `#0E1223` | `#222735` |
| Relief, survol | `#1A1E2F` | `#272F42` |
| Bordures | `#334155` | `#334155` |
| Texte | `#F8FAFC` (17,8:1) | `#F8FAFC` (14,2:1) |
| Texte secondaire | `#94A3B8` (7,3:1) | `#94A3B8` (5,8:1) |
| Accent (boutons) | Bleu `#2563EB`, texte blanc (5,2:1) | Or `#F59E0B`, texte encre (8,3:1) |
| Liens, sélection | Bleu clair `#60A5FA` | Violet `#A78BFA` |
| Récompenses (XP, badges) | Or `#FBBF24`, seule couleur chaude de l'écran | Or `#F59E0B`, même famille que l'accent |
| Courbe du joueur | Bleu `#338CED` | Or foncé `#D28E05` |
| Courbe du bot | Orange `#E76624` | Violet `#9887EF` |

Ma recommandation est la A : l'or n'y sert qu'aux récompenses, donc l'XP et les badges ressortent, et les hausses et baisses restent les couleurs les plus lisibles de l'écran. La B a plus de personnalité, mais quatre teintes vives y cohabitent ; le violet y reste en aplat, sans dégradé.

## Architecture

Monorepo npm workspaces, tout en TypeScript. Versions relevées sur npm le 2026-12-08 : React 19.3, Vite 8.4, TypeScript 7.0, Tailwind 4.3, Fastify 5.12, Zod 4.6, Vitest 5.1, lightweight-charts 5.3, `@anthropic-ai/sdk` 1.18. Plusieurs sont des versions majeures récentes : je lis leur documentation avant de les utiliser.

Le serveur fait autorité : les vrais noms, les dates et les valeurs futures n'atteignent jamais le navigateur. Une session est un réducteur déterministe (un instantané figé du scénario + un journal de commandes), ce qui donne la reprise après rechargement et le point d'accroche du futur multijoueur. En replay, c'est l'interface qui cadence : elle envoie `advance` et le serveur répond par le jour suivant. Il n'y a donc pas de minuteur côté serveur ni de course entre un clic et un changement de jour.

```
packages/engine/src      moteur pur, sans réseau ni disque
  types.ts session.ts portfolio.ts orders.ts fills.ts fx.ts calendar.ts
  indicators.ts metrics.ts detectors.ts progression.ts wallet.ts
  bot/{strategy,profiles,card,run}.ts   scenario/{build,mystery,rng}.ts
packages/protocol/src    schémas Zod partagés : ws.ts rest.ts debrief.ts
apps/server/src          Fastify + WebSocket, lancé avec tsx
  index.ts app.ts paths.ts   db/{db.ts,migrations/,repos/}
  data/{provider,yahoo,binance,queue,barCache,universe}.ts
  sessions/{manager,replaySession,liveSession,livePoller,catchUp}.ts
  ws/gateway.ts   routes/{sessions,challenges,universe,profile,wallet,live}.ts
  debrief/{facts,ruleBased,claude,service}.ts   scripts/{prefetch,checkProviders}.ts
apps/web/src             React + Vite + Tailwind + zustand
  lib/{socket,api,format}.ts   stores/{session,ui}.ts   styles/tokens.css
  components/{CandleChart,EquityChart,OrderTicket,Portfolio,Orders,ClockBar,DecisionCard}.tsx
  pages/{Home,Wallet,Sandbox,Demo,Challenge,Debrief,Live,Profile}.tsx
e2e/
```

Fichiers les plus critiques : `engine/src/session.ts`, `fills.ts`, `portfolio.ts`, `scenario/build.ts`, et `server/src/data/yahoo.ts`.

**Base SQLite** (`node:sqlite`, intégré à Node 26, mode WAL, fichier dans un dossier `data/` ignoré par git) : `instruments`, `bars_daily`, `bars_intraday`, `fetch_log`, `sessions` (avec instantané du scénario et de l'état), `commands`, `fills`, `equity_points`, `results`, `debriefs`, `profile`, `badges`, `wallet_ledger`, `live_watermarks`.

**WebSocket `/ws`**
- Client : `hello`, `advance{cmdId, days}`, `order.place{cmdId, …}`, `order.cancel`, `finish`. Chaque commande porte un `cmdId` pour être rejouable sans double effet.
- Serveur : `snapshot` (état complet à la connexion), `ack`, `tick{bars, fx, portfolio, ghostEquity?, events, pause?}`, `finished`.

**REST** : `/api/health`, `/api/universe`, `/api/challenges`, `/api/profile`, `/api/wallet` (solde, historique, recharge), `/api/live`, `/api/sessions` (création, liste, détail), `/api/sessions/:id/result` et `/debrief`, `/api/instruments/:id/bars` (refusé pendant une partie mystère).

## Porte-monnaie

- **Écran dédié** : solde disponible, argent engagé (positions du live, mise d'une partie en cours), historique des mouvements, bouton « Recharger » avec montants proposés ou montant libre.
- **Recharge** : possible à tout moment hors partie, refusée pendant une partie pour que la comparaison avec le bot reste équitable.
- **Replay** : au lancement, le joueur choisit une mise prélevée sur le solde ; le bot reçoit la même somme ; à la fin, la mise et le résultat reviennent au solde. Abandonner une partie liquide le portefeuille au dernier cours, sans XP.
- **Live** : achats et ventes débitent et créditent directement le solde.
- **Scores et XP en pourcentage**, donc recharger ne fausse rien. L'écran distingue ce que le joueur a versé de ce que son compte vaut : son gain réel est la différence, pas le solde.
- Chaque mouvement est une ligne du journal `wallet_ledger` ; le solde s'en déduit.

## Règles du moteur

- **Exécution en replay** : le joueur voit les bougies jusqu'au jour J inclus et passe ses ordres « après la clôture ». Un ordre au marché s'exécute à l'**ouverture du jour coté suivant** de l'actif. Raison : les bourses ne ferment pas à la même heure, donc exécuter à la clôture de J permettrait d'acheter à Paris en connaissant déjà la clôture américaine du même jour. Cette règle couvre aussi le cas du marché fermé.
- **Ordres en attente** : évalués sur les bougies suivantes, jamais sur celle de leur création. Un achat limite s'exécute si le plus bas passe sous la limite. Un stop-loss se déclenche si le plus bas passe sous le stop, au pire des deux entre le stop et l'ouverture (on apprend ainsi le risque de trou de cotation). Si stop-loss et take-profit sont touchés le même jour, le stop-loss l'emporte. Stop-loss et take-profit d'une position s'annulent l'un l'autre.
- **Équité joueur/bot** : les ordres du bot passent par le même réducteur, les mêmes règles et les mêmes frais que ceux du joueur. Le bot ne lit que les données jusqu'à J.
- **Devises** : les déclenchements et exécutions se font sur les prix d'origine. L'argent du joueur est uniquement en euros, débité ou crédité au taux du jour (un seul taux EUR/USD par jour, reporté le week-end). Chaque position garde sa quantité, son prix moyen d'origine et son coût en euros ; le gain se décompose exactement en effet prix, effet change et frais.
- **Calendriers** : une partie historique suit l'union des jours cotés de ses actifs (la crypto cote le week-end, les actions sont alors « fermées »). Les indicateurs sont calculés sur les bougies propres à chaque actif.
- **Période mystère** : conversion en euros, puis base 100 avec un facteur unique par actif ; aucun symbole de devise, taux de change ni volume affiché ; calendrier limité aux jours où tous les actifs cotent, pour que les jours fériés ne trahissent ni la place ni la saison. Le bot joue sur les mêmes séries transformées. Au débrief, les vrais prix et l'effet de change réel sont reconstitués.
- **Historique d'amorçage** : environ 250 bougies avant le début, visibles par le joueur comme par le bot. Un tirage mystère est rejeté si un actif n'a pas cet historique.

## Données de marché

- **Actions et change** : appel direct à l'API graphique de Yahoo (`/v8/finance/chart`), sans clé. Vérifié depuis ton poste : LVMH en journalier depuis 2000, EUR/USD depuis fin 2003 (avec des dates explicites), environ 15 minutes de retard sur Paris.
- **Crypto** : Binance, paires en USDT (BTC depuis août 2017), par pages de 1000 bougies.
- **Pièges repérés** : les bougies EUR/USD sont horodatées à minuit heure de Londres (la date se lit dans le fuseau de la place, pas en UTC) ; la bougie du jour en cours est incomplète et ne doit pas être mise en cache.
- **Fragilité de Yahoo (accès non officiel)** : un seul fichier fournisseur, une file d'appels avec temporisation, un script `data:prefetch` qui remplit le cache pour que le replay fonctionne hors ligne, un script `data:check` pour tester les sources à la demande. Les tests tournent sur des réponses enregistrées, sans réseau.

## Bot, démo et débrief

- **Stratégie** : suivi de tendance par croisement de moyennes mobiles, filtre RSI, stop placé à un multiple de l'ATR, taille de position calculée pour risquer une fraction fixe du capital. Les trois profils diffèrent par leurs paramètres (réactivité, risque par trade, poids maximal par position), calibrés par un script qui fait tourner chaque profil sur tous les défis.
- **Fiche de décision** : action, actif, taille, prix, stop-loss, take-profit, condition d'invalidation, confiance, justification en français tirée des valeurs des indicateurs.
- **Démo commentée** : replay piloté par le bot, sans mise ; le serveur signale une pause à chaque fiche ; marqueurs et niveaux tracés sur le graphique ; lexique des termes.
- **Courbe fantôme** : le serveur n'envoie qu'une valeur par jour déjà joué, sans liquidités ni exposition, et jamais la suite.
- **Débrief** : des détecteurs repèrent les erreurs typiques (pas de stop-loss, concentration, vente panique, achat en surachat, frais excessifs, pertes qu'on laisse courir). Le débrief par règles s'affiche tout de suite. En parallèle, ces faits, les métriques des deux portefeuilles et les fiches du bot partent vers Claude en un seul appel à sortie structurée (`client.messages.parse` avec `zodOutputFormat`, effort `medium` fixé explicitement). Si Claude répond, son analyse remplace le débrief par règles ; en cas d'erreur d'authentification, de délai dépassé, de refus ou de réponse invalide, le débrief par règles reste. Le résultat est conservé par partie.
- J'active le repli automatique en cas de refus du modèle (`fallbacks: "default"`, en bêta) si l'appel structuré l'accepte ; à vérifier dans le SDK au moment de l'écrire.

## Gamification

- **Défis historiques** (dates ajustées à la disponibilité des données) : Krach Covid 2020, Crise financière 2008-2009, Marché baissier 2022, Hiver crypto 2022, Rallye de l'IA 2023.
- **Période mystère** : période et sous-ensemble d'actifs tirés d'une graine, donc rejouables à l'identique ; « Jour N » au lieu des dates, « Actif A, B, C… » au lieu des noms.
- **XP et niveaux** : XP pour une partie terminée, bonus si le bot est battu ou si la perte maximale reste limitée ; les niveaux débloquent les bots et les défis.
- **Badges** : une douzaine (premier trade gagnant, portefeuille diversifié, stop-loss sur toutes les positions, bot battu, etc.).
- **Scores** : historique des parties et meilleurs résultats face à chaque bot.

## Mode live

Portefeuille persistant aux cours du moment, alimenté par le porte-monnaie. Une seule fonction sert au rafraîchissement, au rattrapage au démarrage et au réveil du PC : elle évalue les ordres sur les bougies parues depuis un repère par actif, tous actifs fusionnés par ordre chronologique (un take-profit peut financer un achat limite). Un ordre ne voit que les bougies ouvertes après sa création ; l'exécution et l'avancée du repère sont enregistrées dans la même transaction, pour ne jamais exécuter deux fois. Les horaires de marché viennent des données Yahoo, sans calendrier de jours fériés à maintenir. Les divisions d'actions sont appliquées aux positions et aux ordres pendant le rattrapage.

## Jalons et critères de validation

1. **Moteur + porte-monnaie + replay bac à sable.** Commence par un essai technique depuis le vrai chemin du projet (espaces et parenthèses) : `tsc --noEmit`, proxy Vite vers le WebSocket, un graphique en chandeliers.
   - Tests : tables d'exécution (trou sous le stop, stop-loss et take-profit le même jour, pas d'évaluation sur la bougie de création), identité comptable (variation de valeur = effet prix + effet change − frais), report du taux le week-end, journal du porte-monnaie (mise prélevée puis rendue, recharge refusée en partie), lecture des réponses enregistrées, déterminisme du réducteur.
   - À observer : recharger le porte-monnaie puis miser ; Apple, LVMH et BTC de janvier à juin 2020 ; un achat en dollars débite des euros au taux du jour ; BTC bouge le week-end pendant que les actions sont fermées ; un rechargement de page reprend au même jour ; le replay marche hors ligne après préchargement ; le résultat revient au solde.
2. **Bot + démo + comparatif + débrief.**
   - Tests : les décisions du bot jusqu'à un jour donné sont identiques sur série tronquée et sur série complète ; aucun message ne contient d'ordre du bot ni de point fantôme futur ; schéma du débrief et replis avec un SDK simulé.
   - À observer : la démo se met en pause sur chaque fiche ; la courbe fantôme s'affiche ; le débrief par règles est remplacé par celui de Claude.
3. **Gamification et période mystère.**
   - Tests : déterminisme de la graine ; test de fuite (aucun message d'une partie mystère ne contient symbole, nom, date, devise ou volume) ; reconstitution exacte des vrais prix au débrief ; tables d'XP et de badges.
   - À observer : « Actif A », « Jour N », aucune devise ; révélation au débrief ; les niveaux débloquent les profils de bot.
4. **Mode live.**
   - Tests sur bougies enregistrées : un stop touché application fermée s'exécute une seule fois ; un ordre passé en cours de bougie ignore un plus bas antérieur ; un arrêt brutal ne provoque pas de double exécution ; une division d'action est appliquée.
   - À observer : mention « différé » sur Paris ; un ordre limite exécuté à travers un redémarrage, avec la bonne heure ; un ordre mis en attente quand le marché est fermé ; le solde du porte-monnaie suit les achats et les ventes.

À la fin de chaque jalon : tests verts, parcours réel dans le navigateur avec captures, critique et audit de l'interface, avis de l'agent « joueur novice », revue de code et de sécurité, corrections, commit sur `v1`, puis ta validation.

## Risques, par ordre d'attaque

1. Anticipation des cours et équité joueur/bot : règle d'ouverture suivante et test sur série tronquée écrits avant toute interface.
2. Fragilité de Yahoo : isolation du fournisseur, préchargement et réponses enregistrées dès les premiers jours.
3. Comptabilité multi-devises et porte-monnaie : test d'identité comptable dès le premier commit du moteur.
4. Fuites en période mystère : test de fuite sur les messages, essai précoce de l'axe « Jour N ».
5. Rattrapage en live : écrit sur les fonctions d'exécution du moteur et testé avant le jalon 4.
6. Versions majeures récentes (TypeScript 7, Vite 8, lightweight-charts 5) : essai technique du premier jour. Pas de linter dépendant de l'API de TypeScript tant que sa compatibilité avec la version 7 n'est pas vérifiée.
7. Skills lus depuis le disque : si le lanceur d'`impeccable` ne peut pas s'exécuter sur ton poste, j'applique sa procédure de repli documentée et je te le signale.

## Vérification

- `npm test` : tests Vitest du moteur et tests d'intégration du serveur, sans réseau.
- `npm run dev`, puis le parcours « à observer » du jalon en cours, piloté dans Chrome avec `agent-browser`, captures à l'appui.
- Un appel réel à Claude pour vérifier le débrief (environ 0,10 $).

## Compléments du jalon 2, validés le 2026-12-09

Ces décisions complètent ou remplacent ce qui précède pour le jalon 2.

**Bot, démo, adversaire**
- Les trois profils sont accessibles dès le jalon 2 ; leur verrouillage par niveaux arrive au jalon 3.
- L'adversaire se choisit au lancement de chaque partie (rapide, période proposée, libre) : sans adversaire, ou l'un des trois profils. Un réglage fixe l'adversaire proposé par défaut.
- La démo commentée porte sur une ou deux périodes fixes et courtes (environ trois mois, trois actifs), choisies pour que le bot y prenne des décisions variées.

**Intelligence artificielle : facultative**
- L'application doit rester entièrement utilisable sans clé API. Le bot, la démo, la courbe de l'adversaire et l'analyse de fin de partie fonctionnent par règles, sans réseau.
- L'IA ne sert qu'à rédiger l'analyse de fin de partie. Elle est désactivée par défaut : aucune requête ne part vers un fournisseur tant que le joueur ne l'a pas activée dans les réglages. Pas d'aide de l'IA pendant la partie.
- Fournisseurs : Anthropic (clé du joueur, choix du modèle), ou tout service au format OpenAI « chat completions » à une adresse donnée par le joueur (OpenAI, Mistral, modèle local).
- Déclenchement au choix : automatique à la fin de chaque partie, ou à la demande depuis la page de résultat.
- La clé est enregistrée dans un fichier à part, hors de la base (`data/secrets.json`, ignoré par git), et n'est jamais renvoyée au navigateur, qui n'en connaît que la provenance et les quatre derniers caractères. Changer l'adresse d'un service efface la clé enregistrée pour lui. Une clé `ANTHROPIC_API_KEY` présente dans l'environnement est reconnue mais n'active rien.

**Page Réglages** (entrée de la barre de navigation)
- Analyse par IA : activation, fournisseur, clé, modèle, déclenchement, bouton de test (liste les modèles, gratuit).
- Jeu : adversaire par défaut, vitesse de lecture par défaut, pause automatique quand un ordre s'exécute.
- Remise à zéro des parties et du porte-monnaie, avec confirmation (les cours et les réglages sont conservés).

**Écran de partie**
- Dans une fenêtre d'au moins 1280 × 540 px, ou d'au moins 768 × 600 px, l'écran occupe exactement la hauteur de la fenêtre : la partie gauche (actifs, graphiques) ne défile jamais, la colonne de droite (ordre, positions, ordres) défile seule. Les onglets des actifs tiennent sur une seule ligne quel que soit leur nombre. Dans une fenêtre plus petite, la page défile en entier comme avant.

**Limites du jalon 1 traitées au jalon 2**
- Positions finales dans le résultat, ordres clos conservés dans la vue du compte, avertissement quand l'objectif de gain est sous le prix d'achat.

**Interface**
- Les recommandations issues d'`impeccable` et d'`ui-ux-pro-max` sont produites en lecture seule : aucune n'est appliquée sans l'accord de l'utilisateur.
