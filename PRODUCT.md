# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

TypeScript everywhere, chosen by the user: React + Vite + Tailwind for the interface, a Node server (Fastify, WebSocket, `node:sqlite`), npm workspaces. Local application, no deployment target, no accounts.

## Users

French-speaking beginners who want to learn how to manage a portfolio of stocks and crypto without risking money. They play alone, at home, on a laptop or a phone, in short sessions of a few minutes. They do not know the vocabulary of trading yet.

## Product Purpose

A game that teaches portfolio management with virtual money on real market prices. The player buys and sells real assets, sees the consequences, and compares their decisions with those of a rule-based trading bot that explains every move. Success means the player understands why a decision was good or bad and enjoys coming back for another game.

## Positioning

The teacher is an opponent: the bot plays the same period with the same money and the same rules, and the end-of-game debrief confronts the player's decisions with the bot's, on real historical prices rather than invented ones.

## Operating Context

- Replay mode: a real past period replayed day by day in a few minutes, with pause, single step and speeds. Scripted historical challenges (dates visible) and "mystery period" challenges (dates hidden, assets anonymised, revealed at the debrief).
- Commented demo: the player watches the bot trade and reads a decision card at each move.
- Comparative mode: the player and the bot play the same scenario; the bot's equity curve is visible live, its orders only at the debrief.
- Live mode: a persistent practice portfolio at current prices, without the bot.
- Wallet: one fictional account, visible and rechargeable outside a game; a replay game takes a stake from it and returns the result.

## Capabilities and Constraints

- Assets: 10 CAC 40 stocks, 10 US stocks, 5 cryptocurrencies. Prices from Yahoo Finance (stocks, about 15 minutes delayed in live) and Binance (crypto).
- Orders: market, limit, stop-loss, take-profit, with simulated fees. Long only: no leverage, no short selling.
- A market order is executed at the open of the asset's next trading day.
- Prices are shown in the asset's own currency (USD for US stocks and crypto); the portfolio is valued in euros and the effect of the exchange rate is shown.
- Progression: score against the bot, XP and levels (which unlock the three bot profiles and challenges), badges.
- Interface in French, informal address ("tu"). Numbers and dates in French format.
- Multiplayer is a later goal; nothing multiplayer exists today.

## Brand Commitments

- Dark, trading-platform look with playful touches kept to XP, badges and challenges. The validated palette is charter A, "Salle de marché" (see DESIGN.md).
- The product has no final name yet.
- Every screen carries the notion that this is an educational game, not investment advice.

## Evidence on Hand

- Real historical and current prices from the two data sources above.
- No testimonials, user numbers, partners or press: none may be invented.

## Product Principles

1. Explain every outcome: a number without its reason teaches nothing.
2. Same rules for the player and the bot, visibly.
3. Real prices, fictional money: never suggest that real money is at stake.
4. A beginner must be able to place a first order without knowing any jargon; the vocabulary is introduced in context.
5. Rewards celebrate method (risk kept under control), not luck.

## Accessibility & Inclusion

- Gains and losses are never conveyed by colour alone: they always carry a sign and an arrow. The rise/fall colour pair was chosen because it stays distinguishable with colour-vision deficiencies.
- Text contrast of at least 4.5:1, keyboard access to every control, reduced-motion preference respected.
