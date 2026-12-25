import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/support/bundle-cli.ts"],
    // The *-cli tests spawn `bun`, which slows down while the root
    // `check` runs every package's suite at once.
    testTimeout: 15_000,
  },
});
