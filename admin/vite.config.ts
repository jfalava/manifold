import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

import { loadDeployConfig } from "../iac/src/deploy-config.ts";

const deployConfig = loadDeployConfig();
const adminAniListClientId = deployConfig.anilist.adminClientId ?? "";

// The browser app. Alchemy adds the Cloudflare plugin, which builds src/server.ts as the Worker
// (iac/alchemy.run.ts `main`); a plain `vite dev` or `vite build` has the app without the API.
export default defineConfig({
  base: "/admin/",
  define: {
    "import.meta.env.VITE_ANILIST_IMPLICIT_CLIENT_ID": JSON.stringify(adminAniListClientId),
  },
  server: { port: 5173, strictPort: false },
  plugins: [tailwindcss()],
  optimizeDeps: {
    exclude: ["cloudflare:workers"],
  },
  build: {
    // ui-brand's small font subsets would otherwise be inlined into the CSS as base64, about
    // 100 kB the browser must read before the first paint; as files only the used ones load.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    rolldownOptions: {
      external: ["cloudflare:workers"],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
    tsconfigPaths: true,
  },
});
