import type { Db } from "../db.ts";

export interface SettingsRepo {
  /** Every stored setting: its key, and its value as JSON text. A setting never written is absent. */
  all(): Map<string, string>;
  /** Writes one setting, replacing its previous value. */
  set(key: string, valueJson: string, at: string): void;
}

export function createSettingsRepo(db: Db): SettingsRepo {
  const selectAll = db.prepare("SELECT key, value_json FROM settings");
  const upsert = db.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  );

  return {
    all() {
      const settings = new Map<string, string>();
      for (const row of selectAll.all()) settings.set(String(row.key), String(row.value_json));
      return settings;
    },
    set(key, valueJson, at) {
      upsert.run(key, valueJson, at);
    },
  };
}
