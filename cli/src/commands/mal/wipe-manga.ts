/** @effect-diagnostics asyncFunction:off */
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { errorMessage } from "@manifold/json";
import { AuthConnection } from "@manifold/contract";

import { apiCall, apiConfig, backupCheckApiFlags } from "@/commands/toolbox";
import { loadMalSession, saveMalSession } from "@/login/mal-session";
import { resolveValue } from "@/env-resolve";
import { createMalClient, wipeMalManga } from "@/mal";
import { abortFrame, closeFrame, createProgress, frameDetail, openFrame } from "@/ui";
import { cliError, envString } from "@/effect-kit";

export const wipeMalMangaCommand = Command.make("manga", {
  malToken: Flag.String("mal-token").pipe(
    Flag.optional,
    Flag.withDescription(
      "Overrides keychain login. Prefer MANIFOLD_MAL_TOKEN to keep tokens out of shell history.",
    ),
  ),
  apply: Flag.Boolean("apply").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Delete all MAL manga list entries. Default is a read-only dry run; anime is never touched.",
    ),
  ),
  backupPaused: Flag.Boolean("backup-paused").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Acknowledge all other MAL writers are paused/disconnected. Required with --apply.",
    ),
  ),
  ...backupCheckApiFlags,
}).pipe(
  Command.withDescription(
    "Wipe MAL manga only, across every status, including adult entries. Does not read or modify AniList.",
  ),
  Command.withHandler(({ malToken, apply, backupPaused, apiOrigin, apiToken }) =>
    Effect.tryPromise({
      try: async () => {
        if (apply && !backupPaused) {
          throw cliError(
            "Pause/disconnect other MAL writers, then pass --backup-paused with --apply.",
          );
        }

        openFrame("mal wipe manga");

        // A keychain login is as good as MANIFOLD_TOKEN for this check.
        const config = await apiConfig(apiOrigin, apiToken).catch(() => undefined);

        if (config) {
          const connection = await apiCall(
            config,
            "/v1/auth/mal",
            "GET",
            undefined,
            AuthConnection,
          );

          if (connection.connected) {
            if (apply) {
              throw cliError(
                "The Manifold API is still connected to MAL. Disconnect its MAL backup before wiping; --backup-paused does not override this check.",
              );
            }

            frameDetail(
              "Warning: Manifold's MAL backup is connected and can recreate entries. Disconnect it before --apply.",
            );
          }
        } else {
          frameDetail(
            "API backup connection not checked: no Manifold login or MANIFOLD_TOKEN. Verify other writers are paused yourself.",
          );
        }

        const accessToken = resolveValue(malToken, "MANIFOLD_MAL_TOKEN");

        const client = createMalClient({
          accessToken,
          session: accessToken ? undefined : await loadMalSession(),
          clientSecret: envString("MANIFOLD_MAL_CLIENT_SECRET"),
          saveSession: saveMalSession,
        });

        const progress = createProgress("Delete MAL manga");

        const result = await wipeMalManga({
          client,
          apply,
          scanned: (account, entries) => {
            frameDetail(`Signed in as ${account}. Scanned ${entries.length} manga entries.`);
          },
          progress: (deleted, total) => {
            progress.update(deleted, total, "Deleting manga entries");
          },
        }).finally(() => progress.finish());

        const account = `${result.account} (${result.accountId})`;

        if (!apply) {
          closeFrame(
            `Dry run: ${account}, ${result.scanned} manga entries would be deleted. No entries changed.`,
          );
        } else if (result.scanned === 0) {
          closeFrame(`${account}: manga list is already empty.`);
        } else {
          closeFrame(
            `${account}: deleted ${result.deleted} manga entries; verified empty. Anime untouched.`,
          );
        }
      },
      catch: (cause) => cliError(errorMessage(cause)),
    }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
  ),
);
