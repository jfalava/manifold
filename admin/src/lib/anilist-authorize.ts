/**
 * The AniList callback imports whatever token is in the URL fragment, and
 * AniList's implicit grant gives nothing to tie that token to this browser. So
 * the Authorize button marks the tab, and the callback imports only in a tab
 * that carries a fresh mark: a link someone else crafted has none.
 */
const STARTED_AT_KEY = "manifold:anilist-authorize-started-at";

const AUTHORIZE_WINDOW_MS = 10 * 60_000;

type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Call right before sending this tab to AniList's authorize page. */
export const beginAniListAuthorize = (storage: TabStorage, now: number): void => {
  storage.setItem(STARTED_AT_KEY, String(now));
};

/** True at most once per authorization, and only inside the window. */
export const consumeAniListAuthorize = (storage: TabStorage, now: number): boolean => {
  const raw = storage.getItem(STARTED_AT_KEY);

  storage.removeItem(STARTED_AT_KEY);

  if (raw === null) {
    return false;
  }

  const elapsed = now - Number(raw);

  return elapsed >= 0 && elapsed <= AUTHORIZE_WINDOW_MS;
};

/**
 * AniList client for the admin browser implicit login, injected at build time
 * from `iac/manifold.deploy.json` (`anilist.adminClientId` or
 * `MANIFOLD_ANILIST_ADMIN_CLIENT_ID`). Register `<origin>/admin/api/anilist/callback`
 * on that AniList app; the authorize URL carries no redirect_uri so AniList
 * redirects straight to the registered callback with the hash token.
 */
const readAniListAdminClientId = (): string => {
  const configured: unknown = import.meta.env.VITE_ANILIST_IMPLICIT_CLIENT_ID;

  return typeof configured === "string" ? configured.trim() : "";
};

export const ANILIST_IMPLICIT_CLIENT_ID = readAniListAdminClientId();

export const ANILIST_IMPLICIT_CALLBACK_PATH = "/admin/api/anilist/callback";

/** Same shape as tracker OAuthButtonRow (clientId + response_type=token only). */
export const anilistImplicitAuthorizeUrl = (): string =>
  `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(ANILIST_IMPLICIT_CLIENT_ID)}` +
  `&response_type=token`;

/** What the callback found in the URL fragment AniList returned with. */
export type AniListCallback =
  | { readonly kind: "token"; readonly accessToken: string; readonly expiresIn?: number }
  | { readonly kind: "refused"; readonly message: string };

const NOT_STARTED_HERE =
  "This tab did not start an AniList authorization in the last ten minutes, so the token was not imported. Authorize again from Credentials, or paste the token there.";

const NO_TOKEN =
  "AniList returned no access token. Authorize again, or paste a token on Credentials.";

/**
 * Reads the fragment (with or without its `#`). A token is accepted only in the tab whose
 * Authorize mark is fresh, and the mark is spent either way; an `error` from AniList wins.
 */
export const readAniListCallback = (
  hash: string,
  storage: TabStorage,
  now: number,
): AniListCallback => {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const isStartedHere = consumeAniListAuthorize(storage, now);
  const error = params.get("error");

  if (error !== null && error !== "") {
    const hint = params.get("error_description") ?? params.get("message") ?? params.get("hint");
    return { kind: "refused", message: hint === null ? error : `${error}: ${hint}` };
  }

  const accessToken = params.get("access_token");

  if (accessToken === null || accessToken === "") {
    return { kind: "refused", message: NO_TOKEN };
  }

  // A token nobody asked for from this tab is someone else's link: importing it would attach
  // their AniList account to this registry.
  if (!isStartedHere) {
    return { kind: "refused", message: NOT_STARTED_HERE };
  }

  const expiresIn = Number(params.get("expires_in") ?? Number.NaN);

  return Number.isFinite(expiresIn) && expiresIn > 0
    ? { kind: "token", accessToken, expiresIn }
    : { kind: "token", accessToken };
};
