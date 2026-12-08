import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Logic tests of the interface (formats, ticket checks, clock pacing, reconnection).
// Run with: npx vitest run --config apps/web/vitest.config.ts
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
