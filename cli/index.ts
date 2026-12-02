#!/usr/bin/env bun
import { fileURLToPath } from "node:url";

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Output, TerminalOutput } from "@jfalava/ui-effect-cli/output";
import { ProgramStatus, withProgramStatus } from "@jfalava/ui-effect-cli/status";
import { Style } from "@jfalava/ui-effect-cli/style";
import { errorMessage } from "@manifold/json";
import { Effect } from "effect";
import { CliError, Command } from "effect/cli";

import { makeRootCommand } from "@/cli";
import { loadDotEnv } from "@/dotenv";
import { ui, withInvocation, writeOutput } from "@/ui";
import { CLI_VERSION } from "@/version";

// Pick up CLI credentials from cli/.env (cwd or package-local path).
loadDotEnv(fileURLToPath(new URL("./.env", import.meta.url)));

loadDotEnv(".env");

const output = new TerminalOutput();

const program = Command.runWith(makeRootCommand(CLI_VERSION), {
  version: CLI_VERSION,
})(Bun.argv.slice(2)).pipe(
  Effect.ensuring(Effect.sync(() => output.finish())),
  // @effect-diagnostics-next-line strictEffectProvide:off -- CLI entry point.
  Effect.provide(BunServices.layer),
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- Effect.catch is Effect's combinator, not Promise#catch; runMain owns the fiber.
  Effect.catch((error) =>
    Effect.gen(function* () {
      if ((yield* ProgramStatus).cancelled) {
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
      if ((yield* ProgramStatus).cancelled) {
        return yield* Effect.interrupt;
      }

      process.exitCode = 1;
      writeOutput(`${ui.error(errorMessage(cause))}\n`, process.stderr);
    }),
  ),
  withInvocation,
  Effect.provideService(Style, ui),
  Effect.provideService(Output, output),
  withProgramStatus({
    app: "manifold",
    titlePrefix: "manifold",
    disableEnv: "MANIFOLD_PROGRAM_STATUS",
  }),
);

BunRuntime.runMain(program, { disableErrorReporting: true });
