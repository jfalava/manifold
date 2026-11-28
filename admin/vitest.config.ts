import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Tests run without the TanStack Start and React plugins in vite.config.ts.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
