import path from "node:path";
import { fileURLToPath } from "node:url";

// The project path contains spaces and parentheses: always go through fileURLToPath.
const here = path.dirname(fileURLToPath(import.meta.url));

/** Root of the monorepo (the folder that holds the root package.json). */
export const REPO_ROOT = path.resolve(here, "..", "..", "..");

/** Local, git-ignored folder for the SQLite database and anything else generated at runtime. */
export const DATA_DIR = path.join(REPO_ROOT, "data");

export const DB_PATH = path.join(DATA_DIR, "app.db");
