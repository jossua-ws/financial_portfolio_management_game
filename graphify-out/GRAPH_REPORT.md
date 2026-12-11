# Graph Report - v1  (2026-12-09)

## Corpus Check
- 170 files · ~159,328 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 4 file(s) not represented in the graph (top: (none) 4)

## Summary
- 1994 nodes · 5894 edges · 71 communities (68 shown, 3 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 175 edges (avg confidence: 0.86)
- Token cost: 380,885 input · 0 output

## Community Hubs (Navigation)
- Session Manager and Wallet
- Dev Fake Backend and Sample Market
- Detectors and Bot Calibration
- Provider HTTP Queue and Binance
- Web App Shell and Routing
- Server Bootstrap, DB and Paths
- Play Page and Game Launch
- Bot Strategy and Decision Cards
- Server Test Harness
- Engine Test Scenarios
- Milestone 1 Scope and Market Data
- Database Repositories
- Game Screen Components
- Server App, Origins and Presets
- Protocol Schemas and AI Settings
- Bar Cache and Provider Check
- Order Ticket and Order Checks
- Formatting and Candle Chart
- Result Page and Equity Chart
- Design Charter and Tokens
- Web Package Dependencies
- Asset Universe and Data Availability
- New Game Periods and Dates
- Product Vision and Game Modes
- Settings and Wallet API Routes
- TypeScript Configs
- Working Rules, Skills and Validation
- Engine Orders, Fills and Account
- Sessions REST API
- Yahoo Provider and Bar Fetching
- Game Store Message Handling
- Indicators and Trading Calendar
- OpenAI-Compatible AI Client
- Engine Core Types and Exports
- Commands, Stack and Local Security
- Plan: Architecture and Engine Rules
- Session Repository and Game Specs
- Root Package and Tooling
- Server Package Dependencies
- Engine Synthetic Market Fixtures
- AI Client Contract and Failures
- Game Creation Tests
- Plan: Bot, Demo and Debrief
- Scenario Builder
- Scenario Builder Tests
- Web Socket Connection Lifecycle
- Settings Service
- WebSocket Gateway Tests
- Web API Client and Errors
- Game Store Tests and Playback
- Game Store Open and Resync
- Leak Test: Future Price Audit
- Game Store Commands and Clock
- Historical Challenges and Bot Profiles
- Protocol Package Manifest
- Anthropic Client Tests
- Bot Sweep Script
- WebSocket Gateway
- Engine Session Reducer
- Leak Test: Audited Game Mirror
- Web Socket Transport Types
- Anthropic Client and AI Service
- Leak Test: Audited Game Setup
- Web Entry and Error Boundary
- Design Preview Page Script
- Secret Wrapper for API Keys
- Test Socket and Server Messages
- Web Route Paths
- Engine Package Manifest
- AI Base URL Validation
- File Secret Store

## God Nodes (most connected - your core abstractions)
1. `formatEur()` - 46 edges
2. `createSessionManager()` - 42 edges
3. `vitest` - 38 edges
4. `Scenario` - 37 edges
5. `usePaths()` - 34 edges
6. `addDays()` - 32 edges
7. `buildApp()` - 30 edges
8. `GameScreen()` - 30 edges
9. `cx()` - 27 edges
10. `react` - 26 edges

## Surprising Connections (you probably didn't know these)
- `data:reset-game` --references--> `data:reset-game`  [EXTRACTED]
  CLAUDE.md → apps/server/package.json
- `bot:calibrate` --references--> `bot:calibrate`  [EXTRACTED]
  CLAUDE.md → apps/server/package.json
- `Page Réglages` --semantically_similar_to--> `data:reset-game`  [INFERRED] [semantically similar]
  docs/plan-v1.md → CLAUDE.md
- `data:prefetch` --references--> `data:prefetch`  [EXTRACTED]
  CLAUDE.md → apps/server/package.json
- `data:check` --references--> `data:check`  [EXTRACTED]
  CLAUDE.md → apps/server/package.json

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Garde-fous contre l'anticipation des cours** — docs_plan_v1_anticipation_des_cours, docs_plan_v1_exécution_à_l_ouverture_du_jour_coté_suivant, docs_plan_v1_équité_joueur_bot, docs_plan_v1_le_serveur_fait_autorité, docs_plan_v1_courbe_fantôme, docs_plan_v1_test_sur_série_tronquée, docs_plan_v1_test_de_fuite [INFERRED 0.85]
- **Chaîne du débrief : détecteurs, règles, puis IA facultative** — docs_plan_v1_débrief, docs_plan_v1_détecteurs_d_erreurs, docs_plan_v1_débrief_par_règles, docs_plan_v1_débrief_par_claude, docs_plan_v1_ia_facultative, docs_plan_v1_fournisseurs_d_ia [EXTRACTED 1.00]
- **Boucle de validation d'un jalon** — docs_plan_v1_validation_de_fin_de_jalon, claude_tu_es_ton_propre_juge, claude_agent_joueur_novice, claude_skill_code_review, claude_skill_security_review, claude_skill_agent_browser, claude_skill_impeccable [INFERRED 0.85]
- **Operating Context: game modes around one wallet** — product_replay_mode, product_commented_demo, product_comparative_mode, product_live_mode, product_wallet [EXTRACTED 1.00]
- **Named Rules de la charte A** — design_la_hausse_et_la_baisse_ne_sont_jamais_seules, design_l_or_se_merite, design_le_bleu_agit_il_ne_decrit_pas, design_les_series_gardent_leur_couleur, design_le_titre_parle_seul, design_l_emphase_vient_de_la_graisse_ou_de_la_taille, design_pas_de_halo_colore [EXTRACTED 1.00]
- **Hausse et baisse jamais portées par la couleur seule (produit, charte, aperçu)** — product_gains_losses_never_colour_alone, design_la_hausse_et_la_baisse_ne_sont_jamais_seules, design_hausse_et_baisse, design_charte_apercu_sarcelle_et_corail, design_charte_apercu_deltahtml [INFERRED 0.85]

## Communities (71 total, 3 thin omitted)

### Community 0 - "Session Manager and Wallet"
Cohesion: 0.06
Nodes (59): withTransaction(), ErasedGameData, eraseGameData(), GAME_TABLES, GameTable, db, createSessionManager(), create() (+51 more)

### Community 1 - "Dev Fake Backend and Sample Market"
Cohesion: 0.05
Nodes (46): accountView(), FakeBackend, FakeSocket, periodTitle(), presetSpec(), refusal(), round2(), SampleProfile (+38 more)

### Community 2 - "Detectors and Bot Calibration"
Cohesion: 0.05
Nodes (64): args, average(), COLUMNS, copyDatabase(), copyPath, daysPerYear(), db, evaluate() (+56 more)

### Community 3 - "Provider HTTP Queue and Binance"
Cohesion: 0.05
Nodes (36): ProviderWiringOptions, BinanceProviderOptions, createBinanceProvider(), errorSchema, klinesSchema, parseBinanceKlines(), fakeBinance(), LATER (+28 more)

### Community 4 - "Web App Shell and Routing"
Cohesion: 0.13
Nodes (50): App(), GamePage, RealRoot(), screens(), AppShell(), Disclaimer(), DisclaimerText(), NAV (+42 more)

### Community 5 - "Server Bootstrap, DB and Paths"
Cohesion: 0.06
Nodes (28): loadMigrations(), Migration, MIGRATIONS_DIR, OpenDbOptions, runMigrations(), first, second, tempDirs (+20 more)

### Community 6 - "Play Page and Game Launch"
Cohesion: 0.10
Nodes (44): LaunchFailure(), StakeField(), SUGGESTED_STAKES_EUR, useLaunch(), start(), SUGGESTED_TOPUPS_EUR, topUpError(), TopUpForm() (+36 more)

### Community 7 - "Bot Strategy and Decision Cards"
Cohesion: 0.07
Nodes (47): CardAction, CardDraft, CardImportance, CardKind, CardOutcome, CardSize, DecisionCard, fact() (+39 more)

### Community 8 - "Server Test Harness"
Cohesion: 0.07
Nodes (34): BarCache, loadScenario(), UnknownInstrumentError, DailyBar, YahooChart, cleanup(), datesBetween(), fixedRandom() (+26 more)

### Community 9 - "Engine Test Scenarios"
Cohesion: 0.11
Nodes (38): TicketCheck, createAccount(), empty, holding, reject(), scenario, createSession(), buyX (+30 more)

### Community 10 - "Milestone 1 Scope and Market Data"
Cohesion: 0.06
Nodes (38): scripts, bot:calibrate, data:check, data:prefetch, data:reset-game, dev, start, typecheck (+30 more)

### Community 11 - "Database Repositories"
Cohesion: 0.07
Nodes (27): AppDeps, AvailabilityReader, MarketAvailability, ScenarioRequest, Db, AppliedCommand, CommandRepo, ResultRepo (+19 more)

### Community 12 - "Game Screen Components"
Cohesion: 0.12
Nodes (36): ConfirmDialog(), DiscardDialog(), ASSET_PANEL_ID, AssetTabs(), onKeyDown(), ClosedTag(), tabId(), Feed() (+28 more)

### Community 13 - "Server App, Origins and Presets"
Cohesion: 0.09
Nodes (28): answerFrameworkError(), BODILESS_METHODS, buildApp(), MAX_BODY_BYTES, SAFE_METHODS, statusOf(), toFailure(), toEngineInstrument() (+20 more)

### Community 14 - "Protocol Schemas and AI Settings"
Cohesion: 0.07
Nodes (36): SettingsRepo, FileSchema, Keys, SecretStore, StoredKey, StoredKeySchema, AiSettings, HINT_MIN_KEY_LENGTH (+28 more)

### Community 15 - "Bar Cache and Provider Check"
Cohesion: 0.07
Nodes (31): KnownFxHole, BarCacheOptions, CachedSeries, createProviders(), EmptyRefreshError, EXPECTED_BARS_PER_DAY, firstDate(), GetDailyBarsOptions (+23 more)

### Community 16 - "Order Ticket and Order Checks"
Cohesion: 0.09
Nodes (39): BUY_TYPES, EstimateBlock(), estimateCaption(), Feedback, Fields, OrderTicket(), versusLastClose(), QuickChoice() (+31 more)

### Community 17 - "Formatting and Candle Chart"
Cohesion: 0.09
Nodes (37): CandleChart(), Hover, RangeId, RANGES, readHelpShown(), showRange(), timeKey(), toTimestamp() (+29 more)

### Community 18 - "Result Page and Equity Chart"
Cohesion: 0.11
Nodes (36): EquityChart(), indexAt(), onPointerMove(), EquityChartProps, EquitySeries, pointLabel(), STYLE, textWidth() (+28 more)

### Community 19 - "Design Charter and Tokens"
Cohesion: 0.09
Nodes (26): Accent #2563EB, Accent clair #60A5FA, Bouton d'action principale, Badge, Cards / Containers, Chandeliers, Charte A « Salle de marché », Proposition A. Salle de marché (+18 more)

### Community 20 - "Web Package Dependencies"
Cohesion: 0.07
Nodes (38): dependencies, @fontsource-variable/inter@^5.3.1, lightweight-charts@^5.3.0, lucide-react@^1.89.0, @portfolio-game/engine@*, @portfolio-game/protocol@*, react@^19.3.1, react-dom@^19.3.1 (+30 more)

### Community 21 - "Asset Universe and Data Availability"
Cohesion: 0.10
Nodes (30): AvailabilityOptions, createAvailabilityReader(), datesOf(), readPlayableFrom(), daysBetween(), fxCarryDaysFor(), fxCarryDaysForGame(), fxSoundFrom() (+22 more)

### Community 22 - "New Game Periods and Dates"
Cohesion: 0.15
Nodes (28): addDays(), daysInRange(), formatters, isIsoDate(), isoDateToUtcMs(), utcMsToIsoDate(), findInstrument(), args (+20 more)

### Community 23 - "Product Vision and Game Modes"
Cohesion: 0.10
Nodes (29): Barre du haut, Mini-écran de partie, Grille de partie, Largeurs de contrôle : 375, 768 et 1440 px, Layout, Pastille porte-monnaie, Assets: 10 CAC 40 stocks, 10 US stocks, 5 cryptocurrencies, Binance (+21 more)

### Community 24 - "Settings and Wallet API Routes"
Cohesion: 0.10
Nodes (21): AiService, AiServiceDeps, ApiFailure, FAILURES, providerOf(), ProviderParams, registerSettingsRoutes(), SettingsRouteDeps (+13 more)

### Community 25 - "TypeScript Configs"
Cohesion: 0.06
Nodes (30): compilerOptions, types, extends, include, compilerOptions, jsx, lib, types (+22 more)

### Community 26 - "Working Rules, Skills and Validation"
Cohesion: 0.12
Nodes (24): Agent joueur novice, Agents spécialisés, Charte graphique, Notification sonore, Skill agent-browser, Skill claude-api, Skill code-review, Skill dataviz (+16 more)

### Community 27 - "Engine Orders, Fills and Account"
Cohesion: 0.16
Nodes (29): AccountResult, orderIdFromSeq(), positionOf(), findInstrument(), addBracketChild(), BuySize, cancelAt(), DayContext (+21 more)

### Community 28 - "Sessions REST API"
Cohesion: 0.10
Nodes (13): parseNewGame(), registerSessionRoutes(), SessionParams, SessionManager, Launch, ApiClient, CustomGameCheck, CreateSessionBody (+5 more)

### Community 29 - "Yahoo Provider and Bar Fetching"
Cohesion: 0.14
Nodes (24): createBarCache(), coverageEnd(), coveredRanges(), fetchableRange(), fetchAndStore(), getDailyBars(), incompleteAnswer(), missingRanges() (+16 more)

### Community 30 - "Game Store Message Handling"
Cohesion: 0.10
Nodes (26): CANCEL_MESSAGES, orderKindLabel(), applyTick(), withAccount(), Command, ANSWER_TIMEOUT_MS, awaited, CommandOutcome (+18 more)

### Community 31 - "Indicators and Trading Calendar"
Cohesion: 0.19
Nodes (21): VisibleWindow, Point, readMarket(), barAt(), isMarketOpen(), lastBarDayAtOrBefore(), lastCloseAtOrBefore(), lastDayIndex() (+13 more)

### Community 32 - "OpenAI-Compatible AI Client"
Cohesion: 0.13
Nodes (22): failed(), ANALYSE_TIMEOUT_MS, Body, ChatCompletion, createOpenAiCompatibleClient(), complete(), deadline(), exchange() (+14 more)

### Community 33 - "Engine Core Types and Exports"
Cohesion: 0.16
Nodes (18): CandleChartProps, Game, packages/engine, Episode, Game, maxDrawdownPct(), Metrics, valuePosition() (+10 more)

### Community 34 - "Commands, Stack and Local Security"
Cohesion: 0.10
Nodes (15): Commandes, npm run dev, npm test, SECRETS_PATH, Stack et conventions, @anthropic-ai/sdk, packages/protocol, TypeScript (+7 more)

### Community 35 - "Plan: Architecture and Engine Rules"
Cohesion: 0.16
Nodes (11): Architecture, Courbe fantôme, Historique d'amorçage, lightweight-charts, Multijoueur, Période mystère, Risques par ordre d'attaque, Règles du moteur (+3 more)

### Community 36 - "Session Repository and Game Specs"
Cohesion: 0.14
Nodes (12): createSessionRepo(), NewSession, SessionProgress, SessionRecord, toKind(), toRecord(), GamePlan, FillsContext (+4 more)

### Community 37 - "Root Package and Tooling"
Cohesion: 0.11
Nodes (20): devDependencies, concurrently@^10.1.0, @types/node@^26.0.0, typescript@^7.0.2, vitest@^5.1.2, engines, node, name (+12 more)

### Community 38 - "Server Package Dependencies"
Cohesion: 0.13
Nodes (19): dependencies, @anthropic-ai/sdk@^1.18.0, fastify@^5.12.8, @fastify/websocket@^11.3.8, @portfolio-game/engine@*, @portfolio-game/protocol@*, zod@^4.6.7, devDependencies (+11 more)

### Community 39 - "Engine Synthetic Market Fixtures"
Cohesion: 0.13
Nodes (17): CRASH, DOWN, FLAT, isWeekend(), makeMarket(), MarketInput, MarketInstrument, mixedMarket() (+9 more)

### Community 40 - "AI Client Contract and Failures"
Cohesion: 0.16
Nodes (12): ANALYSE_MAX_RETRIES, ANALYSE_TIMEOUT_MS, ANTHROPIC_BASE_URL, LIST_MODELS_TIMEOUT_MS, AI_FAILURE_MESSAGES, AiClient, AnalyseRequest, AnalyseResult (+4 more)

### Community 41 - "Game Creation Tests"
Cohesion: 0.17
Nodes (14): sessions(), wallet(), as(), count(), expectNothingStarted(), open(), sessions(), summaryOf() (+6 more)

### Community 42 - "Plan: Bot, Demo and Debrief"
Cohesion: 0.20
Nodes (13): Bot de trading, Bot Grok sur Hyperliquid, Débrief, Débrief par Claude, Débrief par règles, Démo commentée, Détecteurs d'erreurs, Fiche de décision (+5 more)

### Community 43 - "Scenario Builder"
Cohesion: 0.22
Nodes (14): alignFx(), buildScenario(), daysBetween(), DEFAULT_WARMUP_BARS, isIsoDate(), isPlausible(), lowerBound(), MAX_FX_CARRY_DAYS (+6 more)

### Community 44 - "Scenario Builder Tests"
Cohesion: 0.21
Nodes (15): BuildScenarioInput, MIN_PLAUSIBLE_VALUE, addDays(), bar(), baseInput(), catchBuildError(), CRYPTO, datesBetween() (+7 more)

### Community 46 - "Settings Service"
Cohesion: 0.29
Nodes (10): createSettingsService(), anthropicKey(), isReady(), openaiKey(), read(), view(), write(), invalidSetting() (+2 more)

### Community 47 - "WebSocket Gateway Tests"
Cohesion: 0.18
Nodes (10): cmdId(), finishGame(), as(), count(), expectRefund(), expectVoid(), flat(), open() (+2 more)

### Community 48 - "Web API Client and Errors"
Cohesion: 0.16
Nodes (14): confirm(), API_PATHS, ApiFailureKind, describeFailure(), failureSentence(), FailureText, httpApi, post() (+6 more)

### Community 49 - "Game Store Tests and Playback"
Cohesion: 0.17
Nodes (10): openConfirm(), discardGame(), pause(), play(), startProtecting(), stepOneDay(), connect(), recording() (+2 more)

### Community 50 - "Game Store Open and Resync"
Cohesion: 0.25
Nodes (15): armWatchdog(), clearClock(), clearWatchdog(), dispatch(), dispose(), forget(), handleError(), handleLink() (+7 more)

### Community 51 - "Leak Test: Future Price Audit"
Cohesion: 0.21
Nodes (9): CATALOGUE, Json, leaks(), numbersOf(), pollEverything(), publicDatePaths(), toCommand(), walk() (+1 more)

### Community 52 - "Game Store Commands and Clock"
Cohesion: 0.24
Nodes (13): confirmFinish(), onCancel(), onSubmit(), cancelOrder(), canCommand(), finishGame(), newCmdId(), now() (+5 more)

### Community 53 - "Historical Challenges and Bot Profiles"
Cohesion: 0.22
Nodes (13): bot:calibrate, Badges, Calibrage des profils, Crise financière 2008-2009, Défis historiques, Gamification, Hiver crypto 2022, Krach Covid 2020 (+5 more)

### Community 54 - "Protocol Package Manifest"
Cohesion: 0.18
Nodes (12): dependencies, @portfolio-game/engine@*, zod@^4.6.7, exports, @portfolio-game/engine, zod, name, private (+4 more)

### Community 55 - "Anthropic Client Tests"
Cohesion: 0.20
Nodes (9): apiError(), ASK, client(), Debrief, AiRequest, AiResponder, fakeFetch(), jsonResponse() (+1 more)

### Community 56 - "Bot Sweep Script"
Cohesion: 0.17
Nodes (8): copyPath, daysPerYear(), db, offline(), periodsWanted, seed, src, now()

### Community 57 - "WebSocket Gateway"
Cohesion: 0.29
Nodes (9): protocolError(), sessionDiscardedNotice(), GatewaySocket, MAX_WS_PAYLOAD_BYTES, parseClientMessage(), registerGateway(), answer(), follow() (+1 more)

### Community 58 - "Engine Session Reducer"
Cohesion: 0.32
Nodes (9): processDay(), cancelOpenOrders(), cancelOrder(), valuation(), advance(), applyCommand(), close(), withAccount() (+1 more)

### Community 59 - "Leak Test: Audited Game Mirror"
Cohesion: 0.22
Nodes (5): advance(), AuditedGame, expectExactSnapshot(), expectExactTick(), DiscardSessionResponse

### Community 60 - "Web Socket Transport Types"
Cohesion: 0.18
Nodes (7): browserSocketFactory(), isServerMessage(), LinkState, RECONNECT_DELAYS_MS, reconnectDelay(), SocketFactory, SocketLike

### Community 61 - "Anthropic Client and AI Service"
Cohesion: 0.33
Nodes (5): canWriteAnalysis(), createAnthropicClient(), failureOf(), createAiService(), build()

### Community 62 - "Leak Test: Audited Game Setup"
Cohesion: 0.33
Nodes (3): startAuditedGame(), audit(), startAuditedPreset()

### Community 63 - "Web Entry and Error Boundary"
Cohesion: 0.25
Nodes (4): ErrorBoundary, Props, State, root

### Community 64 - "Design Preview Page Script"
Cohesion: 0.31
Nodes (9): candleSvg(), deltaHtml(), Données d'exemple déterministes, equitySvg(), icon(), lcg(), makeCandles(), makeEquity() (+1 more)

### Community 65 - "Secret Wrapper for API Keys"
Cohesion: 0.25
Nodes (3): AnthropicClientOptions, Secret, OpenAiCompatibleClientOptions

### Community 68 - "Engine Package Manifest"
Cohesion: 0.25
Nodes (7): exports, name, private, scripts, typecheck, type, version

### Community 69 - "AI Base URL Validation"
Cohesion: 0.53
Nodes (4): isLoopbackHost(), parseBaseUrl(), ParsedBaseUrl, refused()

### Community 70 - "File Secret Store"
Cohesion: 0.53
Nodes (3): createFileSecretStore(), readKeys(), writeKeys()

## Knowledge Gaps
- **13 isolated node(s):** `Skill run`, `Bot Grok sur Hyperliquid`, `Crise financière 2008-2009`, `Hiver crypto 2022`, `Badges` (+8 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 502 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **3 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vitest` connect `Engine Test Scenarios` to `Session Manager and Wallet`, `Provider HTTP Queue and Binance`, `Server Bootstrap, DB and Paths`, `Play Page and Game Launch`, `Bot Strategy and Decision Cards`, `Server Test Harness`, `Server App, Origins and Presets`, `Bar Cache and Provider Check`, `Formatting and Candle Chart`, `Asset Universe and Data Availability`, `New Game Periods and Dates`, `Engine Orders, Fills and Account`, `Sessions REST API`, `Indicators and Trading Calendar`, `Root Package and Tooling`, `Game Creation Tests`, `Scenario Builder Tests`, `WebSocket Gateway Tests`, `Game Store Tests and Playback`, `Leak Test: Future Price Audit`, `Anthropic Client Tests`, `AI Base URL Validation`?**
  _High betweenness centrality (0.098) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `createSessionManager()` (e.g. with `create()` and `discard()`) actually correct?**
  _`createSessionManager()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **What connects `Skill run`, `Bot Grok sur Hyperliquid`, `Crise financière 2008-2009` to the rest of the system?**
  _13 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Session Manager and Wallet` be split into smaller, more focused modules?**
  _Cohesion score 0.06455399061032864 - nodes in this community are weakly interconnected._
- **Why does `Scenario` connect `Engine Core Types and Exports` to `Session Manager and Wallet`, `Dev Fake Backend and Sample Market`, `Detectors and Bot Calibration`, `Bot Strategy and Decision Cards`, `Server Test Harness`, `Engine Orders, Fills and Account`, `Engine Test Scenarios`, `Database Repositories`, `Scenario Builder`, `Engine Synthetic Market Fixtures`, `Bar Cache and Provider Check`, `WebSocket Gateway Tests`, `Order Ticket and Order Checks`, `Leak Test: Future Price Audit`, `Bot Sweep Script`, `Engine Session Reducer`, `Leak Test: Audited Game Mirror`, `Indicators and Trading Calendar`?**
  _High betweenness centrality (0.049) - this node is a cross-community bridge._
- **Should `Dev Fake Backend and Sample Market` be split into smaller, more focused modules?**
  _Cohesion score 0.051643192488262914 - nodes in this community are weakly interconnected._
- **Why does `react` connect `Game Screen Components` to `Web App Shell and Routing`, `Play Page and Game Launch`, `Order Ticket and Order Checks`, `Formatting and Candle Chart`, `Result Page and Equity Chart`, `Web Package Dependencies`, `Web Entry and Error Boundary`?**
  _High betweenness centrality (0.017) - this node is a cross-community bridge._