import { isJsonObject, isString } from "@manifold/json";

/**
 * Deployment values injected into the staged Paperback tracker bundle before
 * module evaluation (`api/scripts/stage-catalog.ts`). Tests and un-staged
 * builds fall back to the default Manifold host constants.
 */
export interface PaperbackDeployConfig {
  readonly domain?: string;
  readonly cookieDomain?: string;
  readonly anilistClientId?: string;
}

declare global {
  // Optional deploy config prepended to staged Paperback tracker bundles.
  var __MANIFOLD_DEPLOY__: unknown;
}

const readInjected = (): PaperbackDeployConfig => {
  const raw: unknown = globalThis.__MANIFOLD_DEPLOY__;

  if (!isJsonObject(raw)) {
    return {};
  }

  return {
    ...(isString(raw.domain) ? { domain: raw.domain } : null),
    ...(isString(raw.cookieDomain) ? { cookieDomain: raw.cookieDomain } : null),
    ...(isString(raw.anilistClientId) ? { anilistClientId: raw.anilistClientId } : null),
  };
};

const readString = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();

  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
};

const injected = readInjected();

export const MANIFOLD_HOST = readString(injected.domain) ?? "manifold.jfa.dev";

export const MANIFOLD_ORIGIN = `https://${MANIFOLD_HOST}`;

export const MANIFOLD_COOKIE_DOMAIN =
  readString(injected.cookieDomain) ??
  (MANIFOLD_HOST === "manifold.jfa.dev" ? "jfa.dev" : MANIFOLD_HOST);

export const MANIFOLD_ANILIST_CLIENT_ID = readString(injected.anilistClientId) ?? "49060";
