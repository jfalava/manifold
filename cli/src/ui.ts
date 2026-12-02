/**
 * manifold's terminal vocabulary on @jfalava/ui-effect-cli. Promise code (Listr callbacks, login waits)
 * cannot read Effect references, so `withInvocation` binds the invocation's style, output and
 * program status once at the entry point and the helpers below read that binding.
 */
import { BunServices } from "@effect/platform-bun";
import { Effect, Redacted } from "effect";
import type { Terminal } from "effect";
import type { ListrTask } from "listr2";

import { hyperlink, hyperlinksEnabled, chunkText } from "@jfalava/ui-effect-cli/hyperlink";
import { createRun as createListrRun } from "@jfalava/ui-effect-cli/listr";
import type { ProgressListr, ProgressRenderer, RunContext } from "@jfalava/ui-effect-cli/listr";
import { Output, TerminalOutput } from "@jfalava/ui-effect-cli/output";
import { createProgress as createLiveProgress } from "@jfalava/ui-effect-cli/progress";
import type { Progress, ProgressOptions } from "@jfalava/ui-effect-cli/progress";
import { confirm, secret, text } from "@jfalava/ui-effect-cli/prompt";
import type { PromptUnavailableError } from "@jfalava/ui-effect-cli/prompt";
import { ProgramStatus } from "@jfalava/ui-effect-cli/status";
import type { StatusSession } from "@jfalava/ui-effect-cli/status";
import { makeUi, Style } from "@jfalava/ui-effect-cli/style";

export { makePhaseReporter } from "@jfalava/ui-effect-cli/listr";
export type { PhaseReporter, RunContext } from "@jfalava/ui-effect-cli/listr";
export { withActivity, withProgress } from "@jfalava/ui-effect-cli/progress";

/** Nerd Font glyphs with detected colour, as before the package. */
export const ui = makeUi();

interface Invocation {
  readonly output: TerminalOutput;
  readonly status: StatusSession | undefined;
  readonly links: boolean;
}

/** Outside an invocation (embedders, unit tests): its own output, no status, no links. */
const detached: Invocation = { output: new TerminalOutput(), status: undefined, links: false };
let current: Invocation | undefined;

const invocation = (): Invocation => current ?? detached;

/** Binds the provided Output and ProgramStatus for Promise code while `effect` runs. */
export const withInvocation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const bound: Invocation = {
      output: yield* Output,
      status: yield* ProgramStatus,
      links: yield* hyperlinksEnabled(),
    };

    current = bound;

    return yield* effect.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (current === bound) {
            current = undefined;
          }
        }),
      ),
    );
  });

/** The invocation's program status, for Promise callbacks. */
export const programStatus = (): StatusSession | undefined => invocation().status;

/** Retained text: clears the live progress region first, and drops terminal commands. */
export const writeOutput = (message: string, stream: NodeJS.WriteStream = process.stdout): void =>
  invocation().output.write(message, stream);

const progressOptions = (): ProgressOptions => {
  const { output, status } = invocation();

  return { ui, output, status };
};

export type Task<Ctx extends RunContext> = ListrTask<
  Ctx,
  typeof ProgressRenderer,
  typeof ProgressRenderer
>;

/** A sequential Listr run drawn in the invocation's progress region. */
export const createRun = <Ctx extends RunContext>(tasks: Task<Ctx>[]): ProgressListr<Ctx> =>
  createListrRun(tasks, progressOptions());

/** A titled live region in the invocation's output. */
export const createProgress = (
  title: string,
  total?: number,
  options: ProgressOptions = {},
): Progress => createLiveProgress(title, total, { ...progressOptions(), ...options });

export const terminalHyperlink = (href: string, label: string): string =>
  hyperlink(href, label, invocation().links);

export const frameDetail = (message: string): void => writeOutput(`${ui.info(message)}\n`);

export const frameUrl = (url: string): void => {
  // A width of 0 (some ptys) means unknown, not an 8-column terminal.
  for (const chunk of chunkText(url, (process.stdout.columns || 80) - 4)) {
    writeOutput(`    ${terminalHyperlink(url, ui.key(chunk))}\n`);
  }
};

export const openFrame = (title: string): void => {
  programStatus()?.phase(title);
  writeOutput(`${ui.heading(title)}\n`);
};

export const closeFrame = (message: string, hasErrors = Boolean(process.exitCode)): void => {
  const status = programStatus();
  status?.summary(message, hasErrors);
  writeOutput(
    `${hasErrors || status?.cancelled ? ui.warning(message) : ui.success(message.split("\n").join("\n  "))}\n`,
  );
};

export const abortFrame = (): void => {
  programStatus()?.summary("Failed", true);
};

/** Runs a package prompt with this invocation's style, output and status. */
const prompted = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) => {
  const { output, status } = invocation();
  const provided = effect.pipe(
    Effect.provideService(Style, ui),
    Effect.provideService(Output, output),
    // @effect-diagnostics-next-line strictEffectProvide:off -- Prompts run from Promise host code.
    Effect.provide(BunServices.layer),
  );

  return status === undefined
    ? provided
    : provided.pipe(Effect.provideService(ProgramStatus, status));
};

/** Asks for approval on stderr, default no. Fails without a terminal on stdin. */
export const confirmInFrame = (
  message: string,
): Effect.Effect<boolean, Terminal.QuitError | PromptUnavailableError> =>
  prompted(confirm(message));

export const promptInFrameWithDefault = (message: string, defaultValue?: string): Promise<string> =>
  Effect.runPromise(prompted(text(message, { default: defaultValue })));

export const promptSecretInFrame = (message: string): Promise<string> =>
  Effect.runPromise(prompted(secret(message))).then(Redacted.value);
