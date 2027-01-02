/** @effect-diagnostics nodeBuiltinImport:off */
/** @effect-diagnostics processEnv:off */
/** @effect-diagnostics schemaSync:off */
/** @effect-diagnostics globalConsole:off */
/** @effect-diagnostics globalJson:off */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { Schema } from "effect";
import { resolveChannel } from "./channel";

const root = resolve(import.meta.dirname, "../..");
const destination = resolve(import.meta.dirname, "../catalog-assets");
const legalFiles = ["LICENSE", "LICENSE-MIT", "ATTRIBUTIONS.md"] as const;

const NonEmptyString = Schema.String.check(Schema.isMinLength(1));

const StageDeploySchema = Schema.Struct({
  domain: Schema.optionalKey(NonEmptyString),
  access: Schema.optionalKey(
    Schema.Struct({
      cookieDomain: Schema.optionalKey(NonEmptyString),
    }),
  ),
  anilist: Schema.optionalKey(
    Schema.Struct({
      trackerClientId: Schema.optionalKey(NonEmptyString),
    }),
  ),
});

const readEnv = (key: string): string | undefined => {
  const value = process.env[key]?.trim();

  return value !== undefined && value.length > 0 ? value : undefined;
};

const readDeployOverrides = () => {
  const envPath = readEnv("MANIFOLD_DEPLOY_CONFIG");
  const configPath =
    envPath !== undefined
      ? isAbsolute(envPath)
        ? envPath
        : resolve(process.cwd(), envPath)
      : resolve(root, "iac/manifold.deploy.json");

  const fromFile = existsSync(configPath)
    ? Schema.decodeSync(Schema.fromJsonString(StageDeploySchema))(readFileSync(configPath, "utf8"))
    : undefined;

  const domain = readEnv("MANIFOLD_DOMAIN") ?? fromFile?.domain;
  const cookieDomain = readEnv("MANIFOLD_ACCESS_COOKIE_DOMAIN") ?? fromFile?.access?.cookieDomain;
  const anilistClientId =
    readEnv("MANIFOLD_ANILIST_TRACKER_CLIENT_ID") ?? fromFile?.anilist?.trackerClientId;

  return {
    ...(domain !== undefined ? { domain } : null),
    ...(cookieDomain !== undefined ? { cookieDomain } : null),
    ...(anilistClientId !== undefined ? { anilistClientId } : null),
  };
};

const channel = resolveChannel();
const injectedDeploy = readDeployOverrides();

const plugin = {
  packageName: "tracker",
  channel: channel.channel,
  id: channel.extensionId,
} as const;

const channelRoot = resolve(destination, plugin.channel);

rmSync(channelRoot, { recursive: true, force: true });

mkdirSync(channelRoot, { recursive: true });

mkdirSync(destination, { recursive: true });

const from = resolve(root, plugin.packageName, "bundles/production", plugin.id);

if (!existsSync(from)) {
  throw new Error(
    `Missing bundled extension at ${from}. Run tracker bundle with ENV=${channel.envValue} first.`,
  );
}

const to = resolve(channelRoot, plugin.id);

cpSync(from, to, { recursive: true });

const stagedBundle = resolve(to, "index.js");

if (existsSync(stagedBundle)) {
  const preamble = `globalThis.__MANIFOLD_DEPLOY__ = ${JSON.stringify(injectedDeploy)};\n`;
  writeFileSync(stagedBundle, preamble + readFileSync(stagedBundle, "utf8"));
}

const bundledIcon = resolve(from, "static/icon.png");

if (existsSync(bundledIcon)) {
  cpSync(bundledIcon, resolve(to, "icon.png"));
}

for (const file of legalFiles) {
  cpSync(resolve(root, file), resolve(destination, file));
}

console.info(
  `[stage-catalog] staged ${plugin.id} → catalog-assets/${plugin.channel}/${plugin.id} (ENV=${channel.envValue})`,
);
