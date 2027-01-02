/** @effect-diagnostics nodeBuiltinImport:off */
/** @effect-diagnostics globalJson:off */
/** @effect-diagnostics globalConsole:off */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import {
  DEFAULT_DEPLOY_CONFIG,
  DEFAULT_SECRETS_STORE,
  deployConfigToEnv,
  loadDeployConfig,
  syncSecretBindings,
} from "../src/deploy-config";

const ENV_KEYS = [
  "MANIFOLD_STACK_NAME",
  "MANIFOLD_DOMAIN",
  "MANIFOLD_DEPLOY_DOCS",
  "MANIFOLD_DEPLOY_ADMIN",
  "MANIFOLD_BACKUPS_BUCKET",
  "MANIFOLD_HISTORY_NAMESPACE",
  "MANIFOLD_HISTORY_AUTHOR_NAME",
  "MANIFOLD_HISTORY_AUTHOR_EMAIL",
  "MANIFOLD_VECTOR_INDEX",
  "MANIFOLD_BLOCKLIST_KV",
  "MANIFOLD_ROUTER_NAME",
  "MANIFOLD_API_NAME",
  "MANIFOLD_ADMIN_NAME",
  "MANIFOLD_DOCS_NAME",
  "MANIFOLD_DOCS_ASSETS_NAME",
  "MANIFOLD_ACCESS_ISSUER",
  "MANIFOLD_ACCESS_AUDIENCE",
  "MANIFOLD_ACCESS_COOKIE_DOMAIN",
  "MANIFOLD_ANILIST_TRACKER_CLIENT_ID",
  "MANIFOLD_ANILIST_ADMIN_CLIENT_ID",
  "MANIFOLD_DEPLOY_CONFIG",
] as const;

const withCleanEnv = (run: () => void): void => {
  for (const key of ENV_KEYS) {
    vi.stubEnv(key, undefined);
  }

  try {
    run();
  } finally {
    vi.unstubAllEnvs();
  }
};

test("defaults fill unset fields from a minimal config file", () => {
  withCleanEnv(() => {
    const dir = mkdtempSync(join(tmpdir(), "mf-deploy-"));
    const path = join(dir, "manifold.deploy.json");
    writeFileSync(path, JSON.stringify({ workers: { api: "custom-api" } }));

    const config = loadDeployConfig({ configPath: path });
    expect(config.workers.api).toBe("custom-api");
    expect(config.workers.router).toBe(DEFAULT_DEPLOY_CONFIG.workers.router);
    expect(config.docs).toBe(true);
    expect(config.admin).toBe(true);
    expect(config.domain).toBeUndefined();
    expect(config.stackName).toBe(DEFAULT_DEPLOY_CONFIG.stackName);
    expect(config.secretsStore).toEqual(DEFAULT_SECRETS_STORE);
  });
});

test("file supplies domain, toggles, resource names, Access, AniList, and secret names", () => {
  withCleanEnv(() => {
    const dir = mkdtempSync(join(tmpdir(), "mf-deploy-"));
    const path = join(dir, "manifold.deploy.json");
    writeFileSync(
      path,
      JSON.stringify({
        domain: "manga.example.com",
        docs: false,
        admin: false,
        stackName: "MyManifold",
        backupsBucket: "my-backups",
        historyNamespace: "my-history",
        vectorIndex: "my-vectors",
        blocklistKv: "my-blocklist",
        workers: {
          router: "r1",
          api: "a1",
          admin: "ad1",
          docs: "d1",
          docsAssets: "da1",
        },
        access: {
          issuer: "https://team.cloudflareaccess.com",
          audience: "aud-123",
          cookieDomain: "example.com",
        },
        anilist: {
          trackerClientId: "11111",
          adminClientId: "22222",
        },
        secretsStore: {
          apiToken: "CUSTOM_TOKEN",
        },
      }),
    );

    const config = loadDeployConfig({ configPath: path });
    expect(config.domain).toBe("manga.example.com");
    expect(config.docs).toBe(false);
    expect(config.admin).toBe(false);
    expect(config.stackName).toBe("MyManifold");
    expect(config.backupsBucket).toBe("my-backups");
    expect(config.historyNamespace).toBe("my-history");
    expect(config.historyAuthor).toEqual({ name: "Manifold", email: "registry@manga.example.com" });
    expect(config.vectorIndex).toBe("my-vectors");
    expect(config.blocklistKv).toBe("my-blocklist");
    expect(config.workers).toEqual({
      router: "r1",
      api: "a1",
      admin: "ad1",
      docs: "d1",
      docsAssets: "da1",
    });
    expect(config.access).toEqual({
      issuer: "https://team.cloudflareaccess.com",
      audience: "aud-123",
      cookieDomain: "example.com",
    });
    expect(config.anilist).toEqual({
      trackerClientId: "11111",
      adminClientId: "22222",
    });
    expect(config.secretsStore.apiToken).toBe("CUSTOM_TOKEN");
    expect(config.secretsStore.githubClientId).toBe("MANIFOLD_GITHUB_CLIENT_ID");
    expect(syncSecretBindings(config.secretsStore)[0]).toEqual({
      bindingName: "MANIFOLD_TOKEN",
      secretName: "CUSTOM_TOKEN",
    });
  });
});

test("env overrides file values", () => {
  withCleanEnv(() => {
    const dir = mkdtempSync(join(tmpdir(), "mf-deploy-"));
    const path = join(dir, "manifold.deploy.json");
    writeFileSync(path, JSON.stringify({ stackName: "FromFile", docs: false, admin: false }));

    vi.stubEnv("MANIFOLD_STACK_NAME", "FromEnv");
    vi.stubEnv("MANIFOLD_DEPLOY_DOCS", "1");
    vi.stubEnv("MANIFOLD_DEPLOY_ADMIN", "true");

    const config = loadDeployConfig({ configPath: path });
    expect(config.stackName).toBe("FromEnv");
    expect(config.docs).toBe(true);
    expect(config.admin).toBe(true);
  });
});

test("overrides beat both file and env", () => {
  withCleanEnv(() => {
    const dir = mkdtempSync(join(tmpdir(), "mf-deploy-"));
    const path = join(dir, "manifold.deploy.json");
    writeFileSync(path, JSON.stringify({ domain: "from-file.example", docs: true }));
    vi.stubEnv("MANIFOLD_DOMAIN", "from-env.example");

    const config = loadDeployConfig({
      configPath: path,
      overrides: { domain: "from-override.example", docs: false },
    });
    expect(config.domain).toBe("from-override.example");
    expect(config.docs).toBe(false);
  });
});

test("deployConfigToEnv encodes toggles and optional values", () => {
  const env = deployConfigToEnv({
    ...DEFAULT_DEPLOY_CONFIG,
    domain: "manga.example",
    docs: false,
    admin: true,
    configPath: undefined,
  });
  expect(env.MANIFOLD_DOMAIN).toBe("manga.example");
  expect(env.MANIFOLD_DEPLOY_DOCS).toBe("0");
  expect(env.MANIFOLD_DEPLOY_ADMIN).toBe("1");
  expect(env.MANIFOLD_ROUTER_NAME).toBe("manifold-router");
  expect(env.MANIFOLD_DEPLOY_CONFIG).toBe("");
});

test("rejects non-object config file and missing explicit configPath", () => {
  withCleanEnv(() => {
    const dir = mkdtempSync(join(tmpdir(), "mf-deploy-"));
    const badPath = join(dir, "bad.json");
    writeFileSync(badPath, "[1, 2, 3]");

    expect(() => loadDeployConfig({ configPath: badPath })).toThrow(/JSON object/);
    expect(() => loadDeployConfig({ configPath: join(dir, "missing.json") })).toThrow(
      /Deploy config not found/,
    );
  });
});

test("warns and falls back when MANIFOLD_DEPLOY_CONFIG points to a missing file", () => {
  withCleanEnv(() => {
    const dir = mkdtempSync(join(tmpdir(), "mf-deploy-"));
    const missingPath = join(dir, "missing-deploy.json");
    vi.stubEnv("MANIFOLD_DEPLOY_CONFIG", missingPath);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const config = loadDeployConfig();
      expect(config.configPath).toBeUndefined();
      expect(config.domain).toBeUndefined();
      expect(config.workers).toEqual(DEFAULT_DEPLOY_CONFIG.workers);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain(missingPath);
    } finally {
      warn.mockRestore();
    }
  });
});

test("checked-in manifold.deploy.json and manifold.deploy.example.json both decode cleanly", () => {
  withCleanEnv(() => {
    const prod = loadDeployConfig({
      configPath: join(import.meta.dirname, "../manifold.deploy.json"),
    });
    expect(prod.domain).toBe("manifold.jfa.dev");
    expect(prod.docs).toBe(true);
    expect(prod.admin).toBe(true);
    expect(prod.access.issuer).toBe("https://jfa-d.cloudflareaccess.com");
    expect(prod.anilist.trackerClientId).toBe("49060");
    expect(prod.anilist.adminClientId).toBe("50915");

    const example = loadDeployConfig({
      configPath: join(import.meta.dirname, "../manifold.deploy.example.json"),
    });
    expect(example.domain).toBe("manifold.example.com");
    expect(example.docs).toBe(false);
    expect(example.admin).toBe(true);
  });
});
