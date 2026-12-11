# Rapport d'avancement — Jalon 2 : bot, démo, adversaire, débrief, réglages

Rédigé le 2026-12-09. Il complète `docs/rapport-jalon-1.md` (jalon 1 et lot « après revue »), qui reste valable pour tout ce qui n'est pas repris ici. Le plan est dans `docs/plan-v1.md` ; sa section « Compléments du jalon 2 » fait foi pour ce jalon.

## 1. Où on en est

| Étape | État |
|---|---|
| Étape 0 — plan, règles de travail, hook sonore, charte | Livrée |
| Jalon 1 — moteur, porte-monnaie, replay jouable | Livré |
| Lot « après revue du jalon 1 » | Livré |
| Jalon 2 — bot, démo commentée, adversaire, débrief, réglages | Livré, en attente de la revue de l'utilisateur |
| Jalon 3 — défis, période mystère, XP, badges | À faire |
| Jalon 4 — mode live | À faire |

En attente d'une décision de l'utilisateur : les recommandations de l'audit d'interface (section 8).

## 2. Ce que le jalon 2 apporte

**Un bot par règles, sans IA**
- Suivi de tendance : il achète quand la moyenne mobile courte est au-dessus de la longue, que le cours est au-dessus de la courte et que le RSI n'est pas trop haut. Chaque achat part avec un stop-loss placé à un multiple de l'ATR. La taille risque une part fixe du portefeuille, plafonnée par un poids maximal et par une réserve de liquidités, deux règles qui valent au moment de l'achat.
- Il sort sur stop-loss, sur objectif de gain (profil Prudent) ou quand la tendance se retourne. Les profils Prudent et Équilibré remontent leur stop quand le cours atteint un nouveau plus haut.
- Trois profils qui ne diffèrent que par leurs réglages (`packages/engine/src/bot/profiles.ts`).

| | Prudent | Équilibré | Agressif |
|---|---|---|---|
| Moyennes mobiles | 20 / 50 | 20 / 50 | 10 / 30 |
| Plafond du RSI (14) | 65 | 70 | 80 |
| Stop, en ATR (14) | 2,5 | 3 | 3,5 |
| Stop suiveur | oui | oui | non |
| Objectif de gain | 5 ATR | aucun | aucun |
| Risque par ordre | 1 % | 2 % | 3 % |
| Poids maximal à l'achat | 20 % | 30 % | 50 % |
| Réserve de liquidités à l'achat | 30 % | 10 % | 2 % |

- Ce qu'il vaut (40 parties rapides de six mois, `npm run bot:calibrate`) : rendement moyen +0,7 % / +4,3 % / +6,4 %, baisse maximale moyenne 3,3 % / 6,7 % / 9,9 %, contre +13,3 % et 17,5 % pour « acheter et garder ». Il limite les pertes plus qu'il ne bat le marché : −6 % à −17 % en 2022 contre −34 %, mais +17 % à +23 % en 2023 contre +82 %.

**Adversaire**
- Au lancement de chaque partie (rapide, période proposée, libre) : sans adversaire, ou l'un des trois bots. Le bot joue la même période, avec la même mise, par le même réducteur.
- Pendant la partie, seule sa courbe est visible (pointillés, étiquette en bout de ligne, phrase « Tu as X € d'avance sur le bot »). Ses ordres, ses positions et ses fiches ne sont révélés qu'à la fin.

**Démo commentée**
- Deux périodes de trois mois sur LVMH, Apple et Bitcoin : « Marché porteur · fin 2024 » et « Marché difficile · automne 2018 », au choix avec l'un des trois bots.
- L'horloge s'arrête sur chaque fiche importante (achat, vente, stop-loss ou objectif touché). Une fiche tient en quatre points : ce qu'il fait, la règle qui s'applique, ce que ça change, la suite. Lexique de huit termes. Bilan de fin et invitation à jouer contre ce bot.
- Une démo ne mise rien, ne touche pas au porte-monnaie, n'apparaît pas dans « Mes parties » et peut tourner à côté d'une partie.

**Résultat et débrief**
- Verdict en titre, comparaison joueur / bot / « acheter et garder » sur le rendement et sur la baisse maximale (tableau et courbes), analyse, fiches du bot révélées, positions finales, tous les ordres.
- L'analyse est toujours rédigée par les règles du serveur, tout de suite et sans réseau, à partir de treize détecteurs d'habitudes (sept coûteuses, six payantes).
- Si le joueur l'a activée dans les réglages, une IA rédige l'analyse à la place : automatiquement à la fin de chaque partie, ou à la demande. Le texte des règles reste affiché pendant la rédaction et en cas d'échec.

**Réglages** (roue dentée à côté du porte-monnaie)
- Jeu : adversaire proposé, vitesse de l'horloge, pause quand un ordre en attente s'exécute.
- Analyse par IA : désactivée par défaut ; Anthropic ou service compatible OpenAI (adresse au choix) ; clé, modèle, test de connexion, déclenchement.
- Tout effacer : parties et porte-monnaie, avec confirmation en toutes lettres.

**Écran de partie**
- Dans une fenêtre d'au moins 1280 × 540 px ou 768 × 600 px, la partie gauche (onglets, bougies, courbe) ne défile jamais et la colonne de droite défile seule. Onglets sur une ligne quel que soit le nombre d'actifs.

**Corrigé au passage**
- Les sept défauts des revues du lot précédent (délai et verrou à la création d'une partie, trou dans le cache des cours dans les deux sens, date de début la plus tardive, date en l'an 9999, bandeau « Partie effacée », mémo de disponibilité, partie rapide hors connexion).
- Trois limites du jalon 1 : positions finales et ordres dans le résultat, ordres annulés avec leur raison, avertissement quand l'objectif de gain est sous le prix d'achat. Titre court dans la barre de partie.

## 3. Lancer et vérifier

Les commandes du jalon 1 sont inchangées. S'y ajoutent :

```
npm run bot:calibrate -w @portfolio-game/server -- [--periods=40] [--seed=1] [--details]
PYTHONHASHSEED=0 GRAPHIFY_MAX_WORKERS=2 graphify update .
```

Écrans sur données d'exemple, sans serveur : `http://127.0.0.1:5173/dev`. Les paramètres d'URL sont décrits en tête de `apps/web/src/dev/DevRoot.tsx` (`?adversaire=`, `?ia=non|demande|auto|echec|panne`, `?cle=`, `?test=`, `?actifs=6`, `?redaction=`, `?profil=nouveau`, `?latence=`).

Instance d'essai sur une copie de la base (ne jamais utiliser `data/app.db` ni `data/secrets.json`) :

```
PORT=3101 DB_PATH=<copie> SECRETS_PATH=<fichier temporaire> ALLOWED_ORIGINS=http://127.0.0.1:4173 npm run start -w @portfolio-game/server
API_TARGET=http://127.0.0.1:3101 npx vite preview --port 4173   (depuis apps/web, après npm run build)
```

## 4. Architecture ajoutée

```
packages/engine/src
  indicators.ts            SMA, EMA, RSI et ATR de Wilder, sur les bougies propres à chaque actif
  bot/profiles.ts          les trois profils
  bot/strategy.ts          décision d'un jour (pure) ; readMarket : ce que le bot voit
  bot/card.ts              DecisionCard : codes et chiffres, aucune phrase
  bot/run.ts               createBotRun, decideBot, stepBot, runBot, settledCards
  benchmark.ts             runBuyAndHold
  timeline.ts              positions et exposition jour par jour
  detectors.ts             detectFindings, topFindings, DETECTOR_THRESHOLDS
packages/protocol/src/index.ts
  réglages, adversaire et démo dans CreateSessionBody, ajouts de SessionView et du tick,
  OpponentResult, BenchmarkResult, DemoView, DebriefContent, DebriefResponse
apps/server/src
  settings/                service des réglages, fichier des clés (hors base)
  ai/                      client Anthropic (SDK), client compatible OpenAI (fetch), règles d'adresse
  sessions/botRuns.ts      course du bot, recalculée à la demande, jamais stockée
  sessions/demoGames.ts    démos (table à part), sessions/demos.ts : les deux périodes
  debrief/                 faits, règles (texte français), invite de l'IA, service
  routes/{settings,demos,debrief}.ts
  db/migrations/004_settings.sql, 005_bot_demo_debrief.sql
apps/web/src
  pages/{Settings,Demos,Result}.tsx, components/{demo,result,game/MarketPane}.tsx
  lib/{botCards,debrief,opponent,chartLabels}.ts
```

Routes ajoutées : `GET /api/settings`, `PATCH /api/settings`, `PUT` et `DELETE /api/settings/ai/:provider/key`, `POST /api/settings/ai/test`, `POST /api/settings/reset`, `GET /api/demos`, `GET /api/sessions/:id/debrief`, `POST /api/sessions/:id/debrief/ai`. `POST /api/sessions` accepte `opponent` et `kind: "demo"`.

Base : table `settings` (004) ; colonnes `sessions.opponent_json`, `sessions.opponent_return_pct`, `results.details_json`, tables `demos` et `debriefs` (005). Les migrations 001 à 005 sont appliquées chez l'utilisateur : ne plus les modifier.

## 5. Décisions prises

| Sujet | Décision | Raison |
|---|---|---|
| Rôle de l'IA | Analyse de fin de partie seulement, facultative, désactivée par défaut | Choix de l'utilisateur : l'application doit rester entièrement utilisable sans clé API |
| Fournisseurs | Anthropic, ou tout service au format OpenAI « chat completions » | Choix de l'utilisateur |
| Clé API | Fichier `data/secrets.json`, hors de la base ; jamais renvoyée au navigateur (provenance et quatre derniers caractères seulement) | La base est copiée pour les essais ; une clé ne doit pas voyager avec elle |
| Adresse d'un service compatible | https, ou http sur cette machine seulement ; la changer efface la clé | Une clé ne part jamais vers une adresse pour laquelle elle n'a pas été saisie |
| Test de connexion | Refusé tant que l'IA est désactivée | Une clé de l'environnement ne doit pas partir sans que le joueur ait activé l'IA |
| Désactiver l'IA, supprimer la clé ou changer d'adresse | Abandonne les analyses en cours | « Aucune demande ne part » doit être vrai tout de suite |
| Profil du bot | Figé avec la partie à sa création | Un réglage ultérieur des profils ne doit pas changer la courbe d'une partie en cours |
| Course du bot | Recalculée, jamais stockée | Fonction déterministe du scénario et du profil ; moins de 100 ms pour la plus grande partie |
| Résultat | Figé à la fin de la partie (`results.details_json`) | Un changement de règles ne réécrit pas le passé |
| Démos | Table à part | Rien de ce qui lit les parties ne peut prendre une démo pour une partie |
| Fiches et constats | Codes et chiffres dans le moteur ; phrases dans l'interface (fiches) et le serveur (débrief) | Un seul endroit par texte, et l'IA reçoit des faits |
| Texte de l'IA trop long | Raccourci proprement plutôt que refusé | Ne pas perdre une analyse payée pour quelques caractères |
| Débrief déjà rédigé par l'IA | Pas de nouvelle rédaction | Pas de seconde requête payante |
| Remise à zéro pendant un lancement | La remise à zéro l'emporte | Le joueur vient de taper la confirmation |
| Constat « trop concentré » | Déclenché sur le total des jours où un seul actif pesait au moins 60 % ; chiffres propres à l'actif nommé | Tout miser sur un actif puis sur un autre reste de la concentration |
| Stop suiveur | Remonté seulement sur un nouveau plus haut depuis l'achat | Les phrases disent qu'il suit la hausse : cela doit être vrai |
| Hooks git de graphify | Non installés | Ils s'arrêtent volontairement dans un worktree lié ; la mise à jour se fait avant chaque commit |
| Développement du serveur | Dans une copie de travail quand l'utilisateur a lancé `npm run dev` | Son serveur recharge le code et applique les migrations à sa vraie base |

## 6. Qualité

- **Tests** : voir les nombres en fin de section 9. Aucun test n'utilise le réseau.
- **Preuves** :
  - le bot ne lit jamais un cours futur (scénario coupé à chaque jour, avec une variante qui laisse le bot décider le dernier jour ; trois mutations vérifiées à la main) ;
  - aucun message d'une partie en cours ne contient une fiche, un ordre, une position ni un point futur du bot ; une démo ne contient rien de postérieur au jour affiché (`sessions/leak.test.ts`) ;
  - aucune requête ne part vers un fournisseur quand l'IA est désactivée ; une clé témoin n'apparaît dans aucune réponse, aucun journal ni aucun fichier de base.
- **Revue de code du moteur** : aucun défaut de triche, d'argent, de plantage ni de divergence. Quinze endroits où le jeu aurait dit quelque chose de faux au joueur, corrigés avec leurs tests.
- **Revue de code du serveur** : aucun défaut grave. Cinq défauts et cinq tests trop faibles, corrigés.
- **Revue de sécurité** : rien de critique, d'élevé ni de moyen. Quatre points faibles corrigés (en-têtes ambiants du SDK Anthropic, clé renvoyée par un service, analyse en vol quand on désactive l'IA, champ de la clé), ainsi que le test de connexion et les fichiers temporaires du fichier des clés.
- **Audit d'interface** (`impeccable`, `ui-ux-pro-max`, axe-core) sur les écrans du jalon 1 : notes « bon » ; huit défauts et onze améliorations proposés, en attente de décision (section 8).

## 7. Limites connues et dette

Les limites 1, 3, 4, 5, 9, 10, 11, 12, 13 et 14 du rapport du jalon 1 restent vraies. S'y ajoutent :

1. **Le bot est déterministe** : une démo ou une partie précédente sur la même période, les mêmes actifs et le même profil montre tout son jeu. Le secret pendant la partie ne vaut que pour une première fois.
2. **Le bot est facile à battre en marché haussier** en achetant et en attendant. La page de résultat montre « acheter et garder » pour que la comparaison porte aussi sur le risque.
3. **Le profil Prudent n'est investi qu'à 14 % en moyenne** : sa courbe est souvent presque plate. Sur une partie d'un mois avec un seul actif, un bot peut ne rien faire.
4. **Seuils des détecteurs** : fixés par jugement et vérifiés sur trois périodes, pas calibrés sur de vraies parties.
5. **`Order` n'a pas de jour de clôture** : un stop annulé à la main ne compte comme « retiré » que lorsque c'est certain, et les ordres annulés sont classés par jour de création.
6. **Gravité du constat de concentration** lue sur l'actif nommé : X à 65 % puis Y à 95 % donne « moyen ».
7. **Les montants des constats sont des estimations qui se recoupent** : ne pas les additionner.
8. **Le résultat ne contient pas les bougies** : les fiches du bot révélées pointent vers les courbes, pas vers un graphique en chandeliers.
9. **`SessionSummary` n'a pas d'indicateur de partie annulée** : « Mes parties » affiche seulement « Contre le bot X ».
10. **Fin d'une démo** : une fiche dont l'ordre est annulé par la fin reste affichée jusqu'au rechargement.
11. **Moyennes mobiles** : les fiches en parlent, elles ne sont pas tracées sur les bougies de la démo.
12. **EUR/USD** : rien ne vérifie d'avance qu'il couvre la fin d'une période récente ; hors connexion, le lancement échoue proprement avec le message « connexion ».
13. **Cache des cours** : un trou déjà présent n'est pas réparé, seuls les nouveaux sont évités ; une série avec une vraie suspension de plusieurs mois serait refusée comme incomplète.
14. **Fichier des clés** : en clair, protégé par les droits du dossier sous Windows.
15. **Confiance liée au port 5173** : une autre application servie sur ce port pendant que le serveur du jeu tourne pourrait agir sur lui.
16. **Non vérifié à la main** : la proposition « enregistrer le mot de passe » du navigateur sur le champ de la clé ; la barre de défilement des onglets avec six actifs sous 1100 px de large ; lecteur d'écran, écran tactile, autres navigateurs.

## 8. Reste à faire

**En attente d'une décision de l'utilisateur**
- Recommandations de l'audit d'interface : D1 (bouton « Acheter » hors de vue dès qu'un montant est saisi en 1280×590 : le fixer en bas de la colonne), D2 à D8, I1 à I11. Trois points à trancher : nouvelle couleur de contour pour les champs (D5), mise par défaut (I4), texte du débrief en 16 px.
- Tracer les moyennes mobiles dans la démo ; entrée « Démo » dans la barre de navigation ; arrêt de l'horloge sur les seules décisions ; « investisseur passif » comme quatrième adversaire ; module SQL de graphify.

**Jalon 3 — gamification** : défis historiques avec repères datés, période mystère, XP et niveaux (verrouillage des profils du bot), badges, scores. Voir le plan.

**Jalon 4 — mode live** : voir le plan.

## 9. Outillage et pièges

- **Serveur de l'utilisateur** : `npm run dev` recharge le code et applique les migrations à `data/app.db`. Développer le serveur dans `apps/server/.work/`, faire une copie de la base avant d'installer une migration (voir `CLAUDE.md`). Sauvegarde du 2026-12-09 : `data/sauvegarde-avant-jalon-2.db`.
- **Hook sonore** : lancé par `cmd /c start /b powershell`, témoin dans `%TEMP%\claude-sound-hook.txt` ; une modification de `.claude/settings.json` n'est prise en compte qu'après `/hooks` ou un redémarrage.
- **graphify** : `graphify update .` avant chaque commit ; jamais `extract`, `label` ni `cluster-only` sans `--no-label` (ils dépenseraient `ANTHROPIC_API_KEY`).
- **Commandes** : le harnais refuse une commande composée qui contient le mot `git`, même dans un motif de recherche.
- **Mémoire** : 2 Go libres sur 15,6 pendant tout le jalon ; Vitest avec `--maxWorkers=2`, une exécution à la fois, trois agents au plus avec des tests.
- **Clé de l'environnement** : `ANTHROPIC_API_KEY` existe sur le poste ; aucun test ni script ne doit la lire.
