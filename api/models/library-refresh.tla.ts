// Model of one title's status in the stored MangaDex library (md_library in the sync Durable
// Object) while reads of the library and a status change overlap. It follows readWholeLibrary,
// readShelf and storeMangaDexStatus in api/src/manifold-sync/mangadex-api.ts. Each action is one
// request MangaDex answers, or the synchronous code after an await, which nothing interrupts.
//
// Left out: changes made on MangaDex itself, which the next read brings in; two status changes of
// one title in flight at once; and failed requests, which store nothing.
//
// Run: bun run --cwd api tla:check

type Status = "reading" | "completed" | "";
type Read = "r1" | "r2";
type ReadKind = "whole" | "shelf";
type ReadStep = "idle" | "asked" | "hydrating" | "done";

/* oxlint-disable prefer-const -- tla-ts models only a top-level `let` as state. */
// MangaDex's status, and the stored one.
let upstream: Status = "reading";
let stored: Status = "reading";

// Two overlapping reads: a whole library, or the "reading" shelf alone.
let readStep: { r1: ReadStep; r2: ReadStep } = { r1: "idle", r2: "idle" };
let kind: { r1: ReadKind; r2: ReadKind } = { r1: "whole", r2: "whole" };
let answered: { r1: Status; r2: Status } = { r1: "", r2: "" };
// host.mdStatusReads: the status set since each read began, if any.
let changed: { r1: Status | "unchanged"; r2: Status | "unchanged" } = {
  r1: "unchanged",
  r2: "unchanged",
};

// setMangaDexStatus, twice in a row at most.
let writeStep: "idle" | "sent" | "accepted" = "idle";
let written: Status = "reading";
let writes = 0;
/* oxlint-enable prefer-const */

const reads: readonly Read[] = ["r1", "r2"];

// withStatusChanges registers the read, then readingStatuses is sent.
export const beginRead = (read: Read, wanted: ReadKind) => {
  if (readStep[read] !== "idle") {
    return;
  }
  kind[read] = wanted;
  readStep[read] = "asked";
};

// MangaDex answers with the statuses it holds now; titles and ratings follow, for seconds.
export const answerRead = (read: Read) => {
  if (readStep[read] !== "asked") {
    return;
  }
  answered[read] = upstream;
  readStep[read] = "hydrating";
};

// The transaction that stores what was read, under what was set since.
export const storeRead = (read: Read) => {
  if (readStep[read] !== "hydrating") {
    return;
  }
  const change = changed[read];
  if (change !== "unchanged") {
    stored = change;
  } else if (kind[read] === "whole" || answered[read] === "reading") {
    stored = answered[read];
  } else if (stored === "reading") {
    // It left the shelf; the next whole read says where it went.
    stored = "";
  }
  readStep[read] = "done";
};

export const sendWrite = (status: Status) => {
  if (writeStep !== "idle" || writes === 2) {
    return;
  }
  writes += 1;
  written = status;
  writeStep = "sent";
};

export const acceptWrite = () => {
  if (writeStep !== "sent") {
    return;
  }
  upstream = written;
  writeStep = "accepted";
};

// storeMangaDexStatus: store it, and tell the reads in progress.
export const storeWrite = () => {
  if (writeStep !== "accepted") {
    return;
  }
  stored = written;
  for (const read of reads) {
    if (readStep[read] === "asked" || readStep[read] === "hydrating") {
      changed[read] = written;
    }
  }
  writeStep = "idle";
};

const settled = () =>
  writeStep === "idle" &&
  reads.every((read) => readStep[read] === "idle" || readStep[read] === "done");

// Once nothing is in flight, the library shows the status MangaDex holds.
export const libraryMatchesMangaDex = () => !settled() || stored === upstream;
