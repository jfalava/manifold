import { configDefaults, defineConfig } from "vitest/config";

// `bun run build:types` emits compiled tests under dist/; run only the sources.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "**/dist/**"],
  },
});
