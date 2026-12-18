import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Tests run without the Tailwind plugin in vite.config.ts.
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
