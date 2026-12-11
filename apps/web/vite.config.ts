import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The API server listens on 3001 in development (see apps/server/src/index.ts).
// API_TARGET points this interface at another local instance of the server, e.g. a test instance
// running on a copy of the database: API_TARGET=http://127.0.0.1:3101. Loopback addresses only.
const SERVER = process.env.API_TARGET ?? "http://127.0.0.1:3001";
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(SERVER)) {
  throw new Error("API_TARGET must be a local address such as http://127.0.0.1:3101");
}

// The project path holds spaces and parentheses: fileURLToPath, never `new URL(...).pathname`.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * A path as a pattern that matches it and nothing else: forward slashes, and every character that
 * means something in a glob escaped (the parentheses of the project path would otherwise be a group).
 */
function literalGlob(absolutePath: string): string {
  return absolutePath.replaceAll("\\", "/").replace(/[()[\]{}!*+?@^$|]/g, "\\$&");
}

/**
 * Files the development server never hands out. It serves any file of the repository on request
 * (`/@fs/<absolute path>`), and the repository holds the game's database: the wallet, and the future
 * prices of the game in progress.
 *
 * Setting `server.fs.deny` replaces Vite's own list instead of adding to it, so that list comes first
 * (as of Vite 8.4; compare with the documentation of `server.fs.deny` when upgrading).
 */
const DENIED_FILES = [
  ".env",
  ".env.*",
  "*.{crt,pem,key,p12,pfx,cer,der}",
  ".npmrc",
  ".yarnrc.yml",
  "**/.git/**",
  // The folder of the database (see apps/server/src/paths.ts), whatever it comes to hold.
  `${literalGlob(path.join(REPO_ROOT, "data"))}/**`,
  // The file of the API keys, by its name, wherever it sits (it follows the database, and DB_PATH can
  // put that anywhere), with the temporary file it is written to before being renamed.
  "**/secrets.json",
  "**/.secrets.json.*",
  // Any SQLite file anywhere, with its write-ahead log and its shared-memory file.
  "*.db",
  "*.db-wal",
  "*.db-shm",
];

/** The interface is never meant to be displayed inside another page (clickjacking). */
const NO_FRAMING = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The page and its API calls share this origin (the proxy below): no other origin has to read an
    // answer of this server. Vite's default would let any page of this machine do so.
    cors: false,
    headers: NO_FRAMING,
    fs: { deny: DENIED_FILES },
    proxy: {
      "/api": { target: SERVER, changeOrigin: false },
      "/ws": { target: SERVER, ws: true, changeOrigin: false },
    },
  },
  // `vite preview` inherits `cors` and `proxy` from `server`; the headers are repeated to say so.
  preview: {
    headers: NO_FRAMING,
  },
});
