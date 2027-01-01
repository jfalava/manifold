// Model of how the CLI renews its Manifold session (apiCallEffect in cli/src/commands/toolbox.ts,
// refreshManifoldSession in cli/src/login/manifold.ts) while two CLI processes share one
// keychain entry. Process p has two API calls in flight on one ApiConfig; process q has one.
// Each action is one request, one keychain access, or the code between two awaits.
//
// The Worker side follows the refresh grant in api/src/manifold-sync/manifold-oauth.ts: it
// revokes the session row, access token included, and inserts the next one, so exactly one
// generation of tokens is valid. A session is modeled by its generation number.
//
// Left out: crashes, network failures, sign-out, and a session that expires more than once. A
// process killed between the grant and the save loses the session: the user signs in again.
//
// Run: bun run --cwd cli tla:check

import { TLA } from "tla";

type Process = "p" | "q";
type Call = "p1" | "p2" | "q1";
type CallStep = "idle" | "renew" | "sent" | "rejected" | "ok" | "failed";
type RefreshStep = "idle" | "load" | "grant" | "save";

const owner: Record<Call, Process> = { p1: "p", p2: "p", q1: "q" };

/* oxlint-disable prefer-const -- tla-ts models only a top-level `let` as state. */
// Worker: the only valid generation. Generation 0's access token can expire.
let valid = 0;
let expired = false;

// Keychain: the stored generation.
let stored = 0;

// withManifoldSessionLock: held from the keychain read to the save.
let lock: Process | "none" = "none";

// Each process's ApiConfig: its generation, and the shared refresh in config.refreshing.
let config = { p: 0, q: 0 };
let refresh: { p: RefreshStep; q: RefreshStep } = { p: "idle", q: "idle" };
// The generation whose refresh token this refresh sends, then the one it was granted.
let using = { p: 0, q: 0 };

let step: { p1: CallStep; p2: CallStep; q1: CallStep } = { p1: "idle", p2: "idle", q1: "idle" };
let sent = { p1: 0, p2: 0, q1: 0 };
let replayed = { p1: false, p2: false, q1: false };

// Refresh requests sent with generation 0's token, which works once.
let grants = 0;
/* oxlint-enable prefer-const */

const isExpired = (generation: number) => generation === 0 && expired;

const calls: readonly Call[] = ["p1", "p2", "q1"];

// `config.refreshing ??= ...`: start a refresh, or wait for the one in flight.
const renew = (call: Call) => {
  const owned = owner[call];
  step[call] = "renew";
  if (refresh[owned] === "idle") {
    refresh[owned] = "load";
  }
};

const send = (call: Call) => {
  sent[call] = config[owner[call]];
  step[call] = "sent";
};

// The refresh settled: every call waiting for it goes on with the new token.
const settle = (owned: Process, generation: number) => {
  config[owned] = generation;
  refresh[owned] = "idle";
  lock = "none";
  for (const call of calls) {
    if (owner[call] === owned && step[call] === "renew") {
      send(call);
    }
  }
};

// Time passes: the first access token expires, on the Worker and by the client's clock.
export const expire = () => {
  expired = true;
};

export const start = (call: Call) => {
  if (step[call] !== "idle") {
    return;
  }
  if (isExpired(config[owner[call]])) {
    renew(call);
  } else {
    send(call);
  }
};

// The Worker answers the API request.
export const answer = (call: Call) => {
  if (step[call] !== "sent") {
    return;
  }
  step[call] = sent[call] === valid && !isExpired(sent[call]) ? "ok" : "rejected";
};

// The 401 reaches the call: replay once, renewing first unless another call already did.
export const handleRejection = (call: Call) => {
  if (step[call] !== "rejected") {
    return;
  }
  if (replayed[call]) {
    step[call] = "failed";
    return;
  }
  replayed[call] = true;
  if (config[owner[call]] === sent[call]) {
    renew(call);
  } else {
    send(call);
  }
};

// refresh: take the lock, then adopt a session another process stored, unless it has expired too.
export const load = (owned: Process) => {
  if (refresh[owned] !== "load" || lock !== "none") {
    return;
  }
  lock = owned;
  if (stored !== config[owned] && !isExpired(stored)) {
    settle(owned, stored);
    return;
  }
  using[owned] = stored;
  refresh[owned] = "grant";
};

// POST /v1/oauth/token: the Worker rotates a valid token. It refuses any other, which fails the
// calls waiting for the refresh.
export const grant = (owned: Process) => {
  if (refresh[owned] !== "grant") {
    return;
  }
  if (using[owned] === 0) {
    grants += 1;
  }
  if (using[owned] !== valid) {
    refresh[owned] = "idle";
    lock = "none";
    for (const call of calls) {
      if (owner[call] === owned && step[call] === "renew") {
        step[call] = "failed";
      }
    }
    return;
  }
  valid += 1;
  using[owned] = valid;
  refresh[owned] = "save";
};

// saveManifoldSession, then config takes the new tokens.
export const save = (owned: Process) => {
  if (refresh[owned] !== "save") {
    return;
  }
  stored = using[owned];
  settle(owned, using[owned]);
};

// No refresh token is ever sent twice, by one process or by both.
export const tokenSpentOnce = () => grants <= 1;

// The keychain never goes back to an older session.
export const keychainMovesForward = TLA.always(
  (before: { stored: number }) => stored >= before.stored,
);

// With the network up, a signed-in user never sees a call fail.
export const noCallFails = () =>
  step.p1 !== "failed" && step.p2 !== "failed" && step.q1 !== "failed";
