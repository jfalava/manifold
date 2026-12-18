/** @effect-diagnostics asyncFunction:off */
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { RegistryEntry } from "@manifold/contract";
import { errorMessage } from "@manifold/json";
import { apiCall, apiConfig, listRegistryRows } from "@/commands/toolbox";
import { coverageComparisons, coverageDifference } from "@/chapter-coverage";
import {
  cliError,
  validateNonNegativeLimit,
  validateDelayMs,
  validateMaxPages,
} from "@/effect-kit";
import { loadRegistrySearchTitles } from "@/registry-titles";
import { resolveAniListToken } from "@/login/anilist";
import { openRegistryReport } from "@/registry-report";
import { RegistryPageBudgetError } from "@/registry-catalog";
import { matchesStatusFilter, parseStatusFilter, STATUS_FILTER_HINT } from "@/registry-status";
import {
  createXComicClient,
  findXComicCandidates,
  selectXComicCandidate,
  XComicBlockedError,
  XCOMIC_ORIGIN,
} from "@/xcomic";
import type { XComicCandidate } from "@/xcomic";
import { closeFrame, createProgress, frameDetail, openFrame } from "@/ui";

const XCOMIC_RESUME_POLICY = {
  searchPolicy: "xcomic-aliases-v1",
  selectionPolicy: "xcomic-no-loss-v2",
};

export const xcomicPrefillCommand = Command.make("xcomic", {
  apply: Flag.Boolean("apply").pipe(Flag.withDefault(false)),
  auditExisting: Flag.Boolean("audit-existing").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Read-only coverage audit including existing links; cannot combine with --apply.",
    ),
  ),
  limit: Flag.Int("limit").pipe(Flag.optional),
  status: Flag.String("status").pipe(
    Flag.withDefault("auto"),
    Flag.withDescription(STATUS_FILTER_HINT),
  ),
  language: Flag.String("language").pipe(
    Flag.withDefault("en"),
    Flag.withDescription("XComic language ID, e.g. en, pt_br or es_419."),
  ),
  origin: Flag.String("origin").pipe(
    Flag.withDefault(XCOMIC_ORIGIN),
    Flag.withDescription("Explicit XComic HTTPS mirror; no automatic failover."),
  ),
  delay: Flag.Int("delay").pipe(Flag.withDefault(1500)),
  maxPages: Flag.Int("max-pages").pipe(Flag.withDefault(200)),
  report: Flag.String("report").pipe(Flag.optional),
  resume: Flag.String("resume").pipe(
    Flag.optional,
    Flag.withDescription("Resume a previous JSONL report; retry errors and challenges."),
  ),
  apiOrigin: Flag.String("api-origin").pipe(Flag.optional),
  apiToken: Flag.String("api-token").pipe(Flag.optional),
  anilistToken: Flag.String("anilist-token").pipe(Flag.optional),
}).pipe(
  Command.withDescription(
    "Backfill XComic edition links using tracker IDs and complete chapter coverage. Dry-run by default; never replaces existing links.",
  ),
  Command.withHandler(
    ({
      apply,
      auditExisting,
      limit,
      status,
      language,
      origin,
      delay,
      maxPages,
      report,
      resume,
      apiOrigin,
      apiToken,
      anilistToken,
    }) =>
      Effect.tryPromise({
        try: async () => {
          if (apply && auditExisting) {
            throw cliError("--audit-existing is read-only; do not combine with --apply.");
          }

          const maximum = Option.getOrUndefined(limit);
          validateNonNegativeLimit(maximum);

          validateDelayMs(delay);

          validateMaxPages(maxPages);

          if (!/^[a-z]{2,3}(?:_[a-z0-9]{2,3})?$/.test(language)) {
            throw cliError("--language must be an XComic language code such as en or pt_br.");
          }

          const config = await apiConfig(apiOrigin, apiToken);
          const statuses = parseStatusFilter(status);
          const token = await resolveAniListToken(Option.getOrUndefined(anilistToken));
          const retryWhen = { ...XCOMIC_RESUME_POLICY, maxPages };

          const journal = openRegistryReport(
            "xcomic",
            apply,
            {
              apiOrigin: config.origin,
              language,
              auditExisting,
              origin,
              anilistAliases: Boolean(token),
            },
            Option.getOrUndefined(report),
            Option.getOrUndefined(resume),
          );

          const path = journal.path;
          const record = journal.record;

          const client = createXComicClient({
            delay,
            maxPages,
            origin,
            onProgress: (message) => progress.detail(message),
            catalog: journal.catalog,
            onCache: record,
          });

          const counts = {
            matched: 0,
            ambiguous: 0,
            unmatched: 0,
            conflicts: 0,
            errors: 0,
            blocked: 0,
            deferred: 0,
          };

          let failure: string | undefined;
          openFrame(`XComic registry prefill → ${apply ? "apply" : "dry run"}`);
          frameDetail(`Report: ${path}`);
          const progress = createProgress("Search XComic and verify titles/coverage");

          try {
            record({
              event: "options",
              apply,
              auditExisting,
              origin,
              language,
              status,
              delay,
              maxPages,
            });
            const rows = await listRegistryRows(config);

            const eligible = rows.filter(
              (row) =>
                !row.tombstoned &&
                (auditExisting || !row.providers.some((link) => link.provider === "xcomic")) &&
                matchesStatusFilter(row.state?.status, statuses) &&
                !journal.skip(row, retryWhen),
            );

            const selectedRows = maximum === undefined ? eligible : eligible.slice(0, maximum);

            const owners = new Map(
              rows.flatMap((row) =>
                row.providers
                  .filter((link) => link.provider === "xcomic")
                  .map((link) => [link.externalId, row.id] as const),
              ),
            );

            for (const [index, row] of selectedRows.entries()) {
              progress.item(`${index + 1}/${selectedRows.length} ${row.title}`);

              const currentId = row.providers.find(
                (link) => link.provider === "xcomic",
              )?.externalId;

              const checked = new Map<string, XComicCandidate>();
              const knownIds = new Set(journal.candidateIds(row));
              let selected: XComicCandidate | undefined;
              let outcome: keyof typeof counts = "unmatched";
              let note = "";
              let retryable = false;

              try {
                const titles = await loadRegistrySearchTitles(row, {
                  anilistToken: token,
                  onIncomplete: () => {
                    retryable = true;
                  },
                  onProgress: (message) => progress.detail(message),
                });

                const candidates = await findXComicCandidates(
                  client,
                  row,
                  titles,
                  language,
                  currentId,
                  {
                    knownIds: [...knownIds],
                    onCandidateId: (id) => {
                      if (knownIds.has(id)) {
                        return;
                      }

                      knownIds.add(id);
                      record({
                        event: "catalog",
                        kind: "candidates",
                        key: row.id,
                        data: [...knownIds],
                      });
                    },
                    onCandidate: (candidate) => checked.set(candidate.id, candidate),
                  },
                );

                selected = selectXComicCandidate(candidates);
                record({
                  event: "selection",
                  key: row.id,
                  selectedId: selected?.id ?? null,
                  comparisons: coverageComparisons(candidates),
                  candidates,
                });

                if (candidates.length) {
                  frameDetail(
                    `${selected ? "SELECTION" : "REVIEW"} ${row.id}: ${selected?.id ?? "no safe coverage winner"}`,
                  );

                  for (const candidate of candidates) {
                    frameDetail(
                      `  ${candidate.id} [${candidate.coverage?.count ?? "?"} chapters; IDs=${candidate.matchedIds.join("+") || "none"}; ${candidate.reasons.join(", ") || "eligible"}]`,
                    );
                  }
                }

                if (!candidates.length) {
                  note = `UNMATCHED ${row.id} ${row.title}`;
                } else if (!selected) {
                  outcome = "ambiguous";
                  note = `REVIEW ${row.id} ${row.title}: no unique identity-verified coverage winner`;
                } else if (owners.has(selected.id) && owners.get(selected.id) !== row.id) {
                  outcome = "conflicts";
                  note = `CONFLICT ${row.id}: xcomic:${selected.id} already belongs to ${owners.get(selected.id)}`;
                } else {
                  if (apply) {
                    await apiCall(
                      config,
                      `/v1/entries/${encodeURIComponent(row.id)}/providers`,
                      "POST",
                      {
                        provider: "xcomic",
                        externalId: selected.id,
                        title: selected.title,
                        sourceName: selected.source,
                        onConflict: "reject",
                        origin: "cli",
                      },
                      RegistryEntry,
                    );
                  }

                  owners.set(selected.id, row.id);
                  outcome = "matched";
                  note = `${apply ? "LINKED" : currentId ? "PROPOSED (existing link unchanged)" : "WOULD LINK"} ${row.id} → xcomic:${selected.id} [${selected.source}; ${selected.coverage?.count} chapters]`;
                }
              } catch (error) {
                outcome =
                  error instanceof XComicBlockedError
                    ? "blocked"
                    : error instanceof RegistryPageBudgetError
                      ? "deferred"
                      : /Provider link conflict:/.test(errorMessage(error))
                        ? "conflicts"
                        : "errors";
                note = `${outcome.toUpperCase()} ${row.id} ${row.title}: ${errorMessage(error)}`;

                if (error instanceof XComicBlockedError) {
                  failure = errorMessage(error);
                }
              }

              counts[outcome]++;
              journal.entry(row, {
                event: "entry",
                entryId: row.id,
                title: row.title,
                outcome,
                retryable,
                ...XCOMIC_RESUME_POLICY,
                retryWhen,
                deferredReason: outcome === "deferred" ? "page_budget" : null,
                candidateIds: [...knownIds],
                selection: {
                  selectedId: selected?.id ?? null,
                  comparisons: coverageComparisons([...checked.values()]),
                },
                currentId: currentId ?? null,
                selectedId: selected?.id ?? null,
                coverageDifference: coverageDifference(
                  checked.get(currentId ?? "")?.coverage,
                  selected?.coverage,
                ),
                candidates: [...checked.values()],
                note,
              });
              frameDetail(note);
              progress.update(index + 1, selectedRows.length, "Checked");

              if (failure) {
                throw cliError(failure);
              }
            }
          } catch (error) {
            failure = errorMessage(error);
            throw error;
          } finally {
            progress.finish();

            try {
              record({
                event: "summary",
                completed: failure === undefined,
                counts,
                ...(failure !== undefined && { error: failure }),
              });
            } finally {
              journal.close();
              closeFrame(
                `${failure ? "Stopped" : counts.errors || counts.conflicts ? "Completed with errors" : apply ? "Applied" : "Dry run complete"}: ${Object.entries(
                  counts,
                )
                  .map(([name, count]) => `${count} ${name}`)
                  .join(
                    "; ",
                  )}\nReport: ${path}${apply && (failure || counts.errors + counts.conflicts > 0) ? "\nSuccessful links remain saved." : ""}`,
                failure !== undefined || counts.errors + counts.conflicts + counts.blocked > 0,
              );
            }
          }

          if (counts.errors || counts.conflicts || counts.blocked) {
            throw cliError(`XComic completed with errors; inspect ${path}`);
          }
        },
        catch: (cause) => cliError(errorMessage(cause)),
      }),
  ),
);
