import type { Fill } from "@portfolio-game/engine";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import type { Db } from "../db.ts";

/**
 * What a finished game reveals beyond its figures: the player's final positions, every order, the
 * buy-and-hold benchmark, the opponent's play and the findings of the detectors. Everything in it
 * stops on the day the game ended on.
 */
export type ResultDetails = Pick<SessionResultResponse, "finalPositions" | "orders" | "benchmark" | "opponent" | "findings">;

/** What a finished game leaves behind, besides its session row. */
export interface StoredResult {
  sessionId: string;
  /** Final equity at full precision. */
  finalEquityEur: number;
  /** What went back to the wallet: the final equity rounded to the cent. */
  payoutEur: number;
  metrics: SessionResultResponse["metrics"];
  equityByDay: number[];
  fills: Fill[];
  /** True when the server ended the game because it could no longer be valued (see `SessionResultResponse.voided`). */
  voided?: boolean;
  /** Absent for a game finished before the details were stored: they are then computed when asked for. */
  details?: ResultDetails;
}

/** What `metrics_json` holds: the metrics, and the mark of a void game. */
type StoredMetrics = StoredResult["metrics"] & { voided?: true };

export interface ResultRepo {
  insert(result: StoredResult): void;
  find(sessionId: string): StoredResult | undefined;
}

/** The details a row holds, or undefined when it holds none, or something that is not them. */
function parseDetails(json: unknown): ResultDetails | undefined {
  if (typeof json !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const details = parsed as Partial<ResultDetails>;
    // Written by `insert` below. The shape is checked as far as the result needs it to be one.
    if (!Array.isArray(details.finalPositions) || !Array.isArray(details.orders) || !Array.isArray(details.findings)) return undefined;
    return {
      finalPositions: details.finalPositions,
      orders: details.orders,
      benchmark: details.benchmark ?? null,
      opponent: details.opponent ?? null,
      findings: details.findings,
    };
  } catch {
    return undefined;
  }
}

export function createResultRepo(db: Db): ResultRepo {
  const insert = db.prepare(
    `INSERT INTO results (session_id, final_equity_eur, payout_eur, metrics_json, equity_json, fills_json, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectOne = db.prepare(
    "SELECT session_id, final_equity_eur, payout_eur, metrics_json, equity_json, fills_json, details_json FROM results WHERE session_id = ?",
  );

  return {
    insert(result) {
      // The table has no column for `voided`: the mark travels in the metrics document, and only when
      // set, so that the rows of ordinary games are written exactly as before.
      const metricsDocument: StoredMetrics = result.voided ? { ...result.metrics, voided: true } : result.metrics;
      insert.run(
        result.sessionId,
        result.finalEquityEur,
        result.payoutEur,
        JSON.stringify(metricsDocument),
        JSON.stringify(result.equityByDay),
        JSON.stringify(result.fills),
        result.details === undefined ? null : JSON.stringify(result.details),
      );
    },
    find(sessionId) {
      const row = selectOne.get(sessionId);
      if (!row) return undefined;
      // Written by `insert` above, in the same shapes.
      const { voided, ...metrics } = JSON.parse(String(row.metrics_json)) as StoredMetrics;
      const stored: StoredResult = {
        sessionId: String(row.session_id),
        finalEquityEur: Number(row.final_equity_eur),
        payoutEur: Number(row.payout_eur),
        metrics,
        equityByDay: JSON.parse(String(row.equity_json)) as number[],
        fills: JSON.parse(String(row.fills_json)) as Fill[],
        voided: voided === true,
      };
      const details = parseDetails(row.details_json);
      if (details) stored.details = details;
      return stored;
    },
  };
}
