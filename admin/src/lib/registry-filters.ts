import type { RegistryListEntry } from "@manifold/contract";

/**
 * The Registry page's search: `status:` matches any of the statuses picked, `has:` any of the
 * trackers picked, `missing:` all of them (`missing:all` is an entry on no tracker), and the
 * conditions combine with AND. Nothing rules out a contradiction such as `has:mal missing:mal`;
 * it just matches no entry. Tombstoned entries match only once `status:tombstoned` is picked.
 */

export const REGISTRY_STATUSES = [
  "reading",
  "on_hold",
  "plan_to_read",
  "dropped",
  "re_reading",
  "completed",
] as const;

/**
 * The trackers an entry syncs to, which the admin binds and filters by; "full coverage" is all
 * three. Every other link is a reader source (Kagane, MangaNato, Chikari…): the readers record it
 * on their own, the contract leaves its name open, and the admin only shows and unlinks it.
 */
export const TRACKER_PROVIDERS = ["anilist", "mal", "mangadex"] as const;
export type TrackerName = (typeof TRACKER_PROVIDERS)[number];

/** A status filter's values: the list statuses, then none and tombstoned. */
export const STATUS_FILTERS = [...REGISTRY_STATUSES, "unset", "tombstoned"] as const;

export const trackerNames: Record<TrackerName, string> = {
  anilist: "AniList",
  mal: "MAL",
  mangadex: "MangaDex",
};

/** The Links column's chips. */
export const trackerCodes: Record<TrackerName, string> = {
  anilist: "AL",
  mal: "MAL",
  mangadex: "MD",
};

export const isTracker = (provider: string): provider is TrackerName =>
  Object.hasOwn(trackerNames, provider);

/** A tracker's name, or a reader source's id as the readers record it. */
export const providerName = (provider: string): string =>
  isTracker(provider) ? trackerNames[provider] : provider;

export const statusNames: Record<(typeof STATUS_FILTERS)[number], string> = {
  reading: "Reading",
  on_hold: "On hold",
  plan_to_read: "Plan to read",
  dropped: "Dropped",
  re_reading: "Re-reading",
  completed: "Completed",
  unset: "No status",
  tombstoned: "Tombstoned",
};

export type RegistryFilterKey = "status" | "has" | "missing";

export type RegistryFilter = Readonly<{ key: RegistryFilterKey; value: string }>;

export const filterOptions: Record<RegistryFilterKey, ReadonlyArray<string>> = {
  status: STATUS_FILTERS,
  has: TRACKER_PROVIDERS,
  missing: [...TRACKER_PROVIDERS, "all"],
};

export const filterKeyNames: Record<RegistryFilterKey, string> = {
  status: "Status",
  has: "Has",
  missing: "Missing",
};

const isKey = (key: string): key is RegistryFilterKey => key in filterOptions;

const lookup = (names: Readonly<Record<string, string>>, value: string) =>
  Object.hasOwn(names, value) ? names[value] : undefined;

/** An option's name: a status, a provider, or `Every tracker` for `missing:all`. */
export function filterValueName(value: string): string {
  return lookup(statusNames, value) ?? (value === "all" ? "Every tracker" : providerName(value));
}

export const statusOf = (entry: RegistryListEntry): string =>
  entry.tombstoned === true ? "tombstoned" : (entry.state?.status ?? "unset");

/** The typed words; a word with `:` is a condition being typed, which searches nothing. */
export const searchText = (text: string): string =>
  text
    .split(/\s+/u)
    .filter((word) => !word.includes(":"))
    .join(" ")
    .trim();

const isLinked = (entry: RegistryListEntry, provider: string) =>
  entry.providers.some((link) => link.provider === provider);

export function matchesRegistryFilters(
  entry: RegistryListEntry,
  text: string,
  filters: ReadonlyArray<RegistryFilter>,
): boolean {
  const picked = (key: RegistryFilterKey) =>
    filters.flatMap((filter) => (filter.key === key ? [filter.value] : []));
  const statuses = picked("status");
  const has = picked("has");
  const missing = picked("missing");
  const status = statusOf(entry);

  if (statuses.length === 0 ? status === "tombstoned" : !statuses.includes(status)) {
    return false;
  }

  if (has.length > 0 && !has.some((provider) => isLinked(entry, provider))) {
    return false;
  }

  if (
    !missing.every((provider) =>
      provider === "all"
        ? !TRACKER_PROVIDERS.some((tracker) => isLinked(entry, tracker))
        : !isLinked(entry, provider),
    )
  ) {
    return false;
  }

  const needle = searchText(text).toLowerCase();

  return (
    needle === "" ||
    entry.title.toLowerCase().includes(needle) ||
    entry.id.toLowerCase().startsWith(needle) ||
    entry.providers.some(
      (link) =>
        link.externalId.toLowerCase().includes(needle) ||
        link.sourceName?.toLowerCase().includes(needle),
    )
  );
}

const normal = (value: string) => value.toLowerCase().replaceAll("_", " ");

/**
 * The condition a word ended by a space names, once its key and the start of its value fit one
 * option only: `status:tomb ` is Status: Tombstoned, and `has:ma ` (MAL, MangaDex) none. The option's value or its name may match. `text` is what is left without that word.
 */
export function typedCondition(
  text: string,
): Readonly<{ key: RegistryFilterKey; value: string; text: string }> | undefined {
  const match = /(?:^|\s)([a-z]+):(\S+)\s$/iu.exec(text);

  if (match === null) {
    return undefined;
  }

  const [word = "", rawKey = "", rawValue = ""] = match;
  const key = rawKey.toLowerCase();
  const value = normal(rawValue);
  const fits = Object.keys(filterOptions)
    .filter(isKey)
    .filter((candidate) => candidate.startsWith(key))
    .flatMap((candidate) =>
      filterOptions[candidate]
        .filter(
          (option) =>
            normal(option).startsWith(value) || normal(filterValueName(option)).startsWith(value),
        )
        .map((option) => ({ key: candidate, value: option })),
    );
  const [only] = fits;
  const rest = text.slice(0, text.length - word.length).trimEnd();

  return fits.length === 1 && only !== undefined
    ? { ...only, text: rest === "" ? "" : `${rest} ` }
    : undefined;
}
