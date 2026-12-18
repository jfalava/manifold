import { Toast } from "@jfalava/ui-effect-ui/toast";
import { DateTime } from "effect";

/** What the admin's pages share: their buttons' look and their toasts. */

export const buttonClass =
  "inline-flex h-control shrink-0 items-center gap-control-gap rounded-lg bg-surface px-control-inset text-[0.8125rem] font-medium whitespace-nowrap text-foreground hover:bg-raised disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-surface";

const onCard =
  "inline-flex shrink-0 items-center font-medium whitespace-nowrap disabled:cursor-default disabled:opacity-50";

/** A button on a card, which is `bg-surface` itself. */
const cardButton = `${onCard} h-control gap-control-gap rounded-lg bg-background px-control-inset text-[0.8125rem] inset-ring inset-ring-border hover:bg-raised disabled:hover:bg-background`;

export const cardButtonClass = `${cardButton} text-foreground`;

/** A card's button that leads to what can't be undone. */
export const cardDangerButtonClass = `${cardButton} text-destructive`;

/** A card's main action. */
export const primaryButtonClass = `${onCard} h-control gap-control-gap rounded-lg bg-primary px-control-inset text-[0.8125rem] text-primary-foreground hover:bg-primary/90 disabled:hover:bg-primary`;

/** A smaller button for a row's actions on a card. */
export const smallButtonClass = `${onCard} h-control-sm gap-1.5 rounded-md bg-background px-2.5 text-[0.8125rem] text-foreground inset-ring inset-ring-border hover:bg-raised disabled:hover:bg-background`;

/** A smaller button that does what can't be undone. */
export const dangerButtonClass = `${onCard} h-control-sm gap-1.5 rounded-md bg-destructive px-2.5 text-[0.8125rem] text-white hover:bg-destructive/90 disabled:hover:bg-destructive`;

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
