#!/usr/bin/env bun
import { fileURLToPath } from "node:url";

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { errorMessage } from "@manifold/json";
import { Effect } from "effect";
import { CliError, Command } from "effect/cli";

import { makeRootCommand } from "@/cli";
import { loadDotEnv } from "@/dotenv";
import { terminalSession, withTerminalSession } from "@/terminal-alert";
import { ui, writeOutput } from "@/ui";
import { finishProgress } from "@/ui/progress";
import { CLI_VERSION } from "@/version";

// Pick up CLI credentials from cli/.env (cwd or package-local path).
loadDotEnv(fileURLToPath(new URL("./.env", import.meta.url)));

loadDotEnv(".env");

const program = Command.runWith(makeRootCommand(CLI_VERSION), {
  version: CLI_VERSION,
})(Bun.argv.slice(2)).pipe(
  Effect.ensuring(Effect.sync(finishProgress)),
  // @effect-diagnostics-next-line strictEffectProvide:off -- CLI entry point.
  Effect.provide(BunServices.layer),
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- Effect.catch is Effect's combinator, not Promise#catch; runMain owns the fiber.
  Effect.catch((error) =>
    Effect.gen(function* () {
      if (terminalSession()?.cancelled) {
        return yield* Effect.interrupt;
      }

      process.exitCode = 1;

      if (!CliError.isCliError(error)) {
        writeOutput(`${ui.error(errorMessage(error))}\n`, process.stderr);
      }
    }),
  ),
  Effect.catchDefect((cause) =>
    Effect.gen(function* () {
      if (terminalSession()?.cancelled) {
        return yield* Effect.interrupt;
      }

      process.exitCode = 1;
      writeOutput(`${ui.error(errorMessage(cause))}\n`, process.stderr);
    }),
  ),
  withTerminalSession,
);

BunRuntime.runMain(program, { disableErrorReporting: true });
