import type { BotProfile, SessionStatus } from "@portfolio-game/engine";
import { z } from "zod";
import type { Db } from "../db.ts";
import { parseStoredProfile } from "./storedProfile.ts";

/**
 * The commented demonstration being watched, without its scenario. Only the day is stored: the
 * bot's books on that day are a deterministic function of the scenario and of the profile.
 */
export interface DemoRecord {
  id: string;
  /** Id of the period in the catalogue of demonstrations. */
  demoId: string;
  title: string;
  /** The bot's parameters, as they were when the demonstration was started. */
  profile: BotProfile;
  /** What the bot starts with. */
  stakeEur: number;
  status: SessionStatus;
  /** Index of the current day in the scenario calendar. */
  day: number;
  /**
   * The ids of the last commands applied, oldest first, to answer a retry without applying it twice.
   * The caller decides how many are kept (see demoGames.ts).
   */
  recentCmdIds: string[];
  createdAt: string;
}

export interface NewDemo extends DemoRecord {
  scenarioJson: string;
}

export interface DemoRepo {
  /** Deletes the previous demonstration and writes this one. Two statements: call it inside a transaction. */
  replace(demo: NewDemo): void;
  /** Undefined for an unknown id, and for a row whose profile cannot be read back. */
  find(id: string): DemoRecord | undefined;
  scenarioJson(id: string): string | undefined;
  saveProgress(id: string, progress: { status: SessionStatus; day: number; recentCmdIds: readonly string[] }): void;
  /** Whether a row was deleted. */
  delete(id: string): boolean;
  /** The ids of the demonstrations stored: one at most. */
  ids(): string[];
}

const RECORD_COLUMNS = "id, demo_id, title, profile_json, stake_eur, status, day, recent_cmd_ids, created_at";

const CommandIds = z.array(z.string());

/** The command ids a column holds. A value that is not a list of ids holds none: nothing is known to have been applied. */
function parseCommandIds(json: unknown): string[] {
  if (typeof json !== "string") return [];
  try {
    const parsed = CommandIds.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function toRecord(row: Record<string, unknown>): DemoRecord | undefined {
  const profile = parseStoredProfile(row.profile_json);
  if (!profile) return undefined;
  return {
    id: String(row.id),
    demoId: String(row.demo_id),
    title: String(row.title),
    profile,
    stakeEur: Number(row.stake_eur),
    status: row.status === "finished" ? "finished" : "active",
    day: Number(row.day),
    recentCmdIds: parseCommandIds(row.recent_cmd_ids),
    createdAt: String(row.created_at),
  };
}

export function createDemoRepo(db: Db): DemoRepo {
  const deleteAll = db.prepare("DELETE FROM demos");
  const insert = db.prepare(`INSERT INTO demos (${RECORD_COLUMNS}, scenario_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const selectOne = db.prepare(`SELECT ${RECORD_COLUMNS} FROM demos WHERE id = ?`);
  const selectScenario = db.prepare("SELECT scenario_json FROM demos WHERE id = ?");
  const selectIds = db.prepare("SELECT id FROM demos");
  const update = db.prepare("UPDATE demos SET status = ?, day = ?, recent_cmd_ids = ? WHERE id = ?");
  const deleteOne = db.prepare("DELETE FROM demos WHERE id = ?");

  return {
    replace(demo) {
      deleteAll.run();
      insert.run(
        demo.id,
        demo.demoId,
        demo.title,
        JSON.stringify(demo.profile),
        demo.stakeEur,
        demo.status,
        demo.day,
        JSON.stringify(demo.recentCmdIds),
        demo.createdAt,
        demo.scenarioJson,
      );
    },
    find(id) {
      const row = selectOne.get(id);
      return row ? toRecord(row) : undefined;
    },
    scenarioJson(id) {
      const row = selectScenario.get(id);
      return row ? String(row.scenario_json) : undefined;
    },
    saveProgress(id, progress) {
      update.run(progress.status, progress.day, JSON.stringify(progress.recentCmdIds), id);
    },
    delete(id) {
      return Number(deleteOne.run(id).changes) > 0;
    },
    ids() {
      return selectIds.all().map((row) => String(row.id));
    },
  };
}
