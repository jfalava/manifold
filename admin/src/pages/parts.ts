import { Toast } from "@jfalava/ui-effect-ui/toast";
import type { OpsSummary } from "@manifold/contract";
import { DateTime } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

/** What the admin's pages share: their buttons' look and their toasts. */

export const buttonClass =
  "inline-flex h-control shrink-0 items-center gap-control-gap rounded-lg bg-control px-control-inset text-[0.8125rem] font-medium whitespace-nowrap text-foreground hover:bg-control-hover disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-control";

const onCard =
  "inline-flex shrink-0 items-center whitespace-nowrap disabled:cursor-default disabled:opacity-50";

/** A button on a card, which is `bg-surface` itself. */
const cardButton = `${onCard} h-control gap-control-gap rounded-lg bg-background px-control-inset text-[0.8125rem] font-medium inset-ring inset-ring-border hover:bg-control-hover disabled:hover:bg-background`;

export const cardButtonClass = `${cardButton} text-foreground`;

/** A card's button that leads to what can't be undone. */
export const cardDangerButtonClass = `${cardButton} text-destructive`;

/** A card's main action. */
export const primaryButtonClass = `${onCard} h-control gap-control-gap rounded-lg px-control-inset text-[0.8125rem] action-fill`;

const smallButton = `${onCard} h-control-sm gap-1.5 rounded-md bg-background px-2.5 text-[0.8125rem] font-medium inset-ring inset-ring-border hover:bg-control-hover disabled:hover:bg-background`;

/** A smaller button for a row's actions on a card. */
export const smallButtonClass = `${smallButton} text-foreground`;

/** A smaller row button that takes something away, such as a connection. */
export const smallCardDangerButtonClass = `${smallButton} text-destructive`;

/** A smaller button that does what can't be undone. */
export const dangerButtonClass = `${onCard} h-control-sm gap-1.5 rounded-md bg-destructive px-2.5 text-[0.8125rem] font-semibold text-destructive-foreground hover:bg-[color-mix(in_srgb,var(--destructive),var(--heading)_10%)] disabled:hover:bg-destructive`;

/** One toast; a later one with the same `id` replaces it. */
export const toast = (
  id: string,
  type: "success" | "error",
  heading: string,
  description?: string,
) => Toast.RequestedAdd({ toast: { id, type, title: heading, description } });

/** A status's colour in a `tone-select`. */
export const statusTones: ReadonlyMap<string, string> = new Map([
  ["reading", "blue"],
  ["re_reading", "blue"],
  ["completed", "green"],
  ["dropped", "red"],
  ["on_hold", "orange"],
]);

/** A moment in the browser's time zone and locale. */
export const when = (millis: number) =>
  DateTime.formatLocal(DateTime.makeUnsafe(millis), { dateStyle: "medium", timeStyle: "short" });

/**
 * How long an op may wait before it reads as stale: AniList's drain runs hourly, and MAL and
 * MangaDex ops go out within minutes, so an older one means a drain stopped or keeps failing.
 */
export const STALE_AFTER_MS = 2 * 3_600_000;

export const isOutboxStale = (summary: OpsSummary, now: number) =>
  summary.oldestPendingAt !== null && now - summary.oldestPendingAt > STALE_AFTER_MS;

const outboxItem = <M>(
  h: Html.H<M>,
  label: string,
  value: string,
  ...after: Array<View.Input<M>>
) => h.span.children(h.span.class("text-muted-foreground").children(`${label} `), value, ...after);

/** What waits to sync: ops by their oldest, and the MangaDex shelf queue, which has no op rows. */
export const outboxView = <M>(h: Html.H<M>, summary: OpsSummary, now: number) => {
  const pending = summary.states.pending ?? 0;
  const isStale = isOutboxStale(summary, now);
  return h.div
    .attrs({ role: "group", "aria-label": "Outbox" })
    .class("grid gap-1 rounded-xl border bg-surface p-card text-[0.8125rem]")
    .children(
      h.div.class("flex flex-wrap gap-x-6 gap-y-1 tabular-nums").children(
        outboxItem(
          h,
          "Waiting to sync",
          summary.oldestPendingAt === null
            ? `${pending} ${pending === 1 ? "op" : "ops"}`
            : `${pending} ${pending === 1 ? "op" : "ops"}, the oldest since ${when(summary.oldestPendingAt)}`,
          isStale &&
            h.span
              .attrs({ "data-tone": "orange", title: "An op has waited longer than 2 hours" })
              .class("ui-pill ml-2")
              .children("Stale"),
        ),

        outboxItem(
          h,
          "MangaDex shelf",
          `${summary.shelfPending} waiting, ${summary.shelfBlocked} blocked`,
        ),
      ),
      summary.shelfLastBlockedError !== null &&
        h.p
          .class("m-0 break-words text-destructive")
          .children(
            h.strong.class("font-semibold").children("Shelf blocked: "),
            summary.shelfLastBlockedError,
          ),
    );
};
