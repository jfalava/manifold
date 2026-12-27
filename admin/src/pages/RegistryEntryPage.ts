import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { ListState, RegistryEntry } from "@manifold/contract";
import type { ProviderLink } from "@manifold/contract";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { RegistryEntryDetail } from "../api";
import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import {
  DRAFT_FIELDS,
  changesOf,
  describeChange,
  describeEvent,
  draftFieldNames,
  draftOf,
  eventKindNames,
  fieldError,
  patchOf,
} from "../lib/registry-entry";
import type { Draft, DraftField } from "../lib/registry-entry";
import {
  REGISTRY_STATUSES,
  TRACKER_PROVIDERS,
  filterValueName,
  isTracker,
  providerName,
  statusNames,
  trackerNames,
} from "../lib/registry-filters";
import type { TrackerName } from "../lib/registry-filters";
import { SaveListStateInput } from "../lib/registry-inputs";
import { pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import {
  cardButtonClass,
  cardDangerButtonClass,
  dangerButtonClass,
  primaryButtonClass,
  smallButtonClass,
  toast,
  when,
} from "./parts";

/**
 * One registry entry, in place of the old edit dialog. List state saves the fields that changed
 * (an emptied one clears its value); Trackers binds one found by Find or pasted, and unlinks one
 * after an inline confirmation; Seen on lists the reader sources the readers linked, which only
 * unlink; Progress and History are read-only; Nuke deletes the AniList entry and tombstones this
 * one. Each write puts the API's answer on the page, then reads this
 * entry again for its history.
 */

// SCHEMAS

const Tracker = Schema.Literals(TRACKER_PROVIDERS);

const Field = Schema.Literals(DRAFT_FIELDS);

const Candidate = Schema.Struct({
  externalId: Schema.String,
  title: Schema.String,
  meta: Schema.String,
});
type Candidate = typeof Candidate.Type;

/** What Find found for one provider; `candidates` is null until it answers. */
const Finding = Schema.Struct({
  isSearching: Schema.Boolean,
  candidates: Schema.NullOr(Schema.Array(Candidate)),
  error: Schema.NullOr(Schema.String),
});

export const RegistryEntryModel = Schema.Struct({
  detail: Schema.NullOr(RegistryEntryDetail),
  error: Schema.NullOr(Schema.String),
  isLoading: Schema.Boolean,
  draft: Schema.Record(Field, Schema.String),
  isSaving: Schema.Boolean,
  findings: Schema.Record(Schema.String, Finding),
  /** Providers whose paste box is open, and what is typed in each. */
  pasting: Schema.Record(Schema.String, Schema.String),
  binding: Schema.Array(Schema.String),
  confirmUnlink: Schema.NullOr(Schema.String),
  unlinking: Schema.Array(Schema.String),
  confirmNuke: Schema.Boolean,
  isNuking: Schema.Boolean,
});
export type RegistryEntryModel = typeof RegistryEntryModel.Type;

export const RegistryEntryMessage = UiSchema.TaggedEnum({
  GotDetail: { detail: RegistryEntryDetail },
  FailedLoad: { error: Schema.String },
  EditedField: { field: Field, value: Schema.String },
  ClickedRevert: {},
  ClickedSave: {},
  SavedState: { state: ListState },
  FailedSave: { error: Schema.String },
  ClickedFind: { provider: Tracker },
  GotCandidates: { provider: Tracker, candidates: Schema.Array(Candidate) },
  FailedFind: { provider: Tracker, error: Schema.String },
  ClickedPaste: { provider: Tracker },
  TypedPaste: { provider: Tracker, value: Schema.String },
  ClosedProvider: { provider: Tracker },
  ClickedBind: { provider: Tracker, externalId: Schema.String },
  ClickedBindPasted: { provider: Tracker },
  Bound: { provider: Tracker, entry: RegistryEntry },
  FailedBind: { provider: Tracker, error: Schema.String },
  AskedUnlink: { provider: Schema.String },
  KeptLink: {},
  ClickedUnlink: { provider: Schema.String },
  Unlinked: { provider: Schema.String, entry: RegistryEntry },
  FailedUnlink: { provider: Schema.String, error: Schema.String },
  AskedNuke: {},
  CancelledNuke: {},
  ClickedNuke: {},
  Nuked: { state: Schema.NullOr(ListState) },
  FailedNuke: { error: Schema.String },
  ClickedOpenNavigation: {},
});
export type RegistryEntryMessage = typeof RegistryEntryMessage.Type;
const Message = RegistryEntryMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const RegistryEntryEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// DERIVED

type Model = RegistryEntryModel;

const linkOf = (model: Model, provider: string) =>
  model.detail?.entry.providers.find((link) => link.provider === provider);

const isTombstoned = (model: Model) => model.detail?.entry.tombstoned === true;

/**
 * Find searches MAL by title, AniList by MAL's links and MangaDex by its matcher, which starts
 * from an AniList or MAL identity, so an entry without one can't.
 */
const canFind = (model: Model, provider: TrackerName) =>
  provider !== "mangadex" ||
  model.detail?.entry.provider !== "local" ||
  linkOf(model, "anilist") !== undefined ||
  linkOf(model, "mal") !== undefined;

/** Where a tracker id opens; the readers' ids are not page addresses. */
const trackerUrls: Record<TrackerName, (id: string) => string> = {
  anilist: (id) => `https://anilist.co/manga/${encodeURIComponent(id)}`,
  mal: (id) => `https://myanimelist.net/manga/${encodeURIComponent(id)}`,
  mangadex: (id) => `https://mangadex.org/title/${encodeURIComponent(id)}`,
};

const without = (list: ReadonlyArray<string>, item: string) =>
  list.filter((entry) => entry !== item);

const withoutKey = <A>(record: Readonly<Record<string, A>>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));

// COMMANDS

class LoadEntry extends Command.Service<LoadEntry>()("admin/registry/LoadEntry", {
  args: { id: Schema.String },
  success: RegistryEntryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ id }) =>
        client.registry.entry({ query: { id } }).pipe(
          Effect.map((detail) => Message.GotDetail({ detail })),
          Effect.catch((error) => Effect.succeed(Message.FailedLoad({ error: errorText(error) }))),
        );
    }),
  );
}

class SaveEntryState extends Command.Service<SaveEntryState>()("admin/registry/SaveEntryState", {
  args: { input: SaveListStateInput },
  success: RegistryEntryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ input }) =>
        client.registry.saveListState({ payload: input }).pipe(
          Effect.map((state) => Message.SavedState({ state })),
          Effect.catch((error) => Effect.succeed(Message.FailedSave({ error: errorText(error) }))),
        );
    }),
  );
}

/**
 * Candidates for a provider the entry lacks. AniList refuses the Worker's searches, so its ids
 * are the links of MAL's results.
 */
class FindCandidates extends Command.Service<FindCandidates>()("admin/registry/FindCandidates", {
  args: { entryId: Schema.String, provider: Tracker, title: Schema.String },
  success: RegistryEntryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      const fromMal = (provider: TrackerName, title: string) =>
        client.registry.searchMal({ query: { q: title } }).pipe(
          Effect.map((hits) =>
            hits.flatMap((hit): ReadonlyArray<Candidate> => {
              const anilist = hit.externalIds?.anilist;
              if (provider === "mal") {
                const year = hit.metadata?.startDate?.slice(0, 4);
                return [
                  {
                    externalId: hit.providerId,
                    title: hit.title,
                    meta: [
                      `MAL ${hit.providerId}`,
                      year,
                      anilist === undefined ? undefined : `links AniList ${anilist}`,
                    ]
                      .filter((part) => part !== undefined)
                      .join(" · "),
                  },
                ];
              }
              return anilist === undefined
                ? []
                : [
                    {
                      externalId: anilist,
                      title: hit.title,
                      meta: `AniList ${anilist}, from MAL ${hit.providerId}'s link`,
                    },
                  ];
            }),
          ),
        );
      const fromMangaDex = (entryId: string, title: string) =>
        client.registry.matchMangaDex({ payload: { entryId } }).pipe(
          Effect.map((result) => {
            const listed = result.candidates.map((candidate): Candidate => ({
              externalId: candidate.externalId,
              title: candidate.title,
              meta: `MangaDex matcher, score ${candidate.score.toFixed(2)}`,
            }));
            const chosen = result.externalId;
            return chosen === undefined ||
              listed.some((candidate) => candidate.externalId === chosen)
              ? listed
              : [
                  {
                    externalId: chosen,
                    title: result.title ?? title,
                    meta: `MangaDex matcher's pick${result.method === undefined ? "" : `, by ${result.method}`}`,
                  },
                  ...listed,
                ];
          }),
        );
      return ({ entryId, provider, title }) =>
        (provider === "mangadex" ? fromMangaDex(entryId, title) : fromMal(provider, title)).pipe(
          Effect.map((candidates) => Message.GotCandidates({ provider, candidates })),
          Effect.catch((error) =>
            Effect.succeed(Message.FailedFind({ provider, error: errorText(error) })),
          ),
        );
    }),
  );
}

class BindLink extends Command.Service<BindLink>()("admin/registry/BindLink", {
  args: { entryId: Schema.String, provider: Tracker, externalId: Schema.String },
  success: RegistryEntryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ entryId, provider, externalId }) =>
        client.registry.bind({ payload: { entryId, provider, externalId } }).pipe(
          Effect.map((entry) => Message.Bound({ provider, entry })),
          Effect.catch((error) =>
            Effect.succeed(Message.FailedBind({ provider, error: errorText(error) })),
          ),
        );
    }),
  );
}

class UnlinkLink extends Command.Service<UnlinkLink>()("admin/registry/UnlinkLink", {
  args: { entryId: Schema.String, provider: Schema.String },
  success: RegistryEntryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ entryId, provider }) =>
        client.registry.unlink({ payload: { entryId, provider } }).pipe(
          Effect.map((entry) => Message.Unlinked({ provider, entry })),
          Effect.catch((error) =>
            Effect.succeed(Message.FailedUnlink({ provider, error: errorText(error) })),
          ),
        );
    }),
  );
}

class NukeEntry extends Command.Service<NukeEntry>()("admin/registry/NukeEntry", {
  args: { entryId: Schema.String },
  success: RegistryEntryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ entryId }) =>
        client.registry.nuke({ payload: { entryId } }).pipe(
          Effect.map(({ state }) => Message.Nuked({ state: state ?? null })),
          Effect.catch((error) => Effect.succeed(Message.FailedNuke({ error: errorText(error) }))),
        );
    }),
  );
}

// VIEW

type H = Html.H<RegistryEntryMessage>;

const cardClass = "grid gap-card rounded-xl border bg-surface p-card";

const card = (
  h: H,
  heading: string,
  note: string | undefined,
  ...children: Array<View.Input<RegistryEntryMessage>>
) =>
  h.section
    .attr("aria-label", heading)
    .class(cardClass)
    .children(
      h.h3
        .class("m-0 flex flex-wrap items-baseline gap-x-2 text-sm font-semibold")
        .children(
          heading,
          note !== undefined &&
            h.small.class("text-xs font-normal text-muted-foreground").children(note),
        ),
      ...children,
    );

const note = (h: H, text: string) =>
  h.p.class("m-0 text-[0.8125rem] text-pretty text-muted-foreground").children(text);

const fieldView = (h: H, model: Model, state: ListState | undefined, field: DraftField) => {
  const value = model.draft[field];
  const change = changesOf(state, model.draft).find((item) => item.field === field);
  const error = fieldError(field, value);
  const isDisabled = isTombstoned(model) || model.isSaving;
  const onInput = ({ value: next }: { readonly value: string }) =>
    Message.EditedField({ field, value: next });
  const tag = () => {
    if (error !== undefined) {
      return h.em.class("text-xs font-normal text-destructive not-italic").children(error);
    }
    if (change === undefined) {
      return undefined;
    }
    return h.em
      .class("text-xs font-normal text-primary not-italic")
      .children(change.to === "" ? "clears" : "changed");
  };
  const input = () => {
    if (field === "status") {
      return h.select
        .disabled(isDisabled)
        .on("change", onInput)
        .children(
          h.option
            .attr("value", "")
            .selected(value === "")
            .children(statusNames.unset),
          REGISTRY_STATUSES.map((status) =>
            h.option
              .attr("value", status)
              .selected(value === status)
              .children(statusNames[status]),
          ),
        );
    }
    if (field === "notes") {
      return h.textarea
        .attr("placeholder", "Nothing noted")
        .value(value)
        .disabled(isDisabled)
        .on("input", onInput);
    }
    const isDate = field === "startedAt" || field === "completedAt";
    return h.input
      .attrs({
        type: isDate ? "date" : "text",
        inputmode: field === "score" ? "decimal" : isDate ? undefined : "numeric",
        placeholder: "—",
        autocomplete: "off",
      })
      .value(value)
      .disabled(isDisabled)
      .on("input", onInput);
  };
  return h.label
    .attrs({
      "data-changed": change === undefined ? undefined : "",
      "data-invalid": error === undefined ? undefined : "",
    })
    .class(field === "notes" ? "entry-field sm:col-span-2 lg:col-span-3" : "entry-field")
    .children(
      h.span.class("flex items-baseline gap-2 font-medium").children(draftFieldNames[field], tag()),
      input(),
    );
};

const listStateView = (h: H, model: Model, state: ListState | undefined) => {
  const changes = changesOf(state, model.draft);
  const canSave =
    changes.length > 0 &&
    !model.isSaving &&
    patchOf(model.detail?.entry.id ?? "", state, model.draft) !== undefined;
  return card(
    h,
    "List state",
    isTombstoned(model)
      ? "A tombstoned entry can't change."
      : "Sent to the trackers it's linked to",
    h.div
      .class("grid gap-card sm:grid-cols-2 lg:grid-cols-3")
      .children(DRAFT_FIELDS.map((field) => fieldView(h, model, state, field))),
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
      h.p
        .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
        .children(
          changes.length === 0
            ? "No changes. An emptied field clears its value."
            : [
                h.strong
                  .class("font-medium text-foreground")
                  .children(`${changes.length} ${changes.length === 1 ? "change" : "changes"}:`),
                ` ${changes.map(describeChange).join(", ")}.`,
              ],
        ),
      h.button
        .attr("type", "button")
        .disabled(changes.length === 0 || model.isSaving)
        .on("click", Message.ClickedRevert())
        .class(cardButtonClass)
        .children("Revert"),
      h.button
        .attr("type", "button")
        .disabled(!canSave)
        .on("click", Message.ClickedSave())
        .class(primaryButtonClass)
        .children(model.isSaving ? "Saving…" : "Save"),
    ),
  );
};

const confirmView = (
  h: H,
  text: string,
  action: Readonly<{ label: string; busy: string; isBusy: boolean; onClick: RegistryEntryMessage }>,
  onCancel: RegistryEntryMessage,
  cancelLabel: string,
) =>
  h.div
    .attr("role", "alert")
    .class(
      "col-span-full flex flex-wrap items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-[0.8125rem]",
    )
    .children(
      h.span.class("min-w-0 flex-1").children(text),
      h.button
        .attr("type", "button")
        .disabled(action.isBusy)
        .on("click", action.onClick)
        .class(dangerButtonClass)
        .children(action.isBusy ? action.busy : action.label),
      h.button
        .attr("type", "button")
        .disabled(action.isBusy)
        .on("click", onCancel)
        .class(smallButtonClass)
        .children(cancelLabel),
    );

const candidatesView = (h: H, model: Model, provider: TrackerName) => {
  const finding = model.findings[provider];
  if (finding === undefined) {
    return undefined;
  }
  const name = trackerNames[provider];
  if (finding.isSearching) {
    return h.p
      .class("col-span-full m-0 flex items-center gap-2 text-[0.8125rem] text-muted-foreground")
      .children(
        icon(h, Refresh01Icon, "size-4 animate-spin"),
        `Searching ${name} for “${model.detail?.entry.title ?? ""}”…`,
      );
  }
  const paste = h.button
    .attr("type", "button")
    .on("click", Message.ClickedPaste({ provider }))
    .class(smallButtonClass)
    .children("Paste an id");
  if (finding.error !== null) {
    return h.p
      .class(
        "col-span-full m-0 flex flex-wrap items-center gap-2 text-[0.8125rem] text-destructive",
      )
      .children(`Find failed: ${finding.error}`, paste);
  }
  const candidates = finding.candidates ?? [];
  const isBinding = model.binding.includes(provider);
  return h.div.class("col-span-full grid gap-1.5").children(
    candidates.map((candidate) =>
      h.div.class("flex items-center gap-3 rounded-lg bg-background px-3 py-2").children(
        h.span
          .class("flex min-w-0 flex-1 flex-col")
          .children(
            h.span.class("truncate text-[0.8125rem] font-medium").children(candidate.title),
            h.span.class("truncate text-xs text-muted-foreground").children(candidate.meta),
          ),
        h.button
          .attr("type", "button")
          .disabled(isBinding)
          .on("click", Message.ClickedBind({ provider, externalId: candidate.externalId }))
          .class(smallButtonClass)
          .children("Bind"),
      ),
    ),
    h.p
      .class("m-0 flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground")
      .children(
        candidates.length === 0
          ? provider === "anilist"
            ? "None of MAL's results link to AniList."
            : `${name} found nothing.`
          : "None of these?",
        paste,
      ),
  );
};

const pasteView = (h: H, model: Model, provider: TrackerName) => {
  const typed = model.pasting[provider];
  if (typed === undefined) {
    return undefined;
  }
  const name = trackerNames[provider];
  const isBinding = model.binding.includes(provider);
  return h.div.class("col-span-full grid gap-1.5").children(
    h.div.class("flex flex-wrap items-center gap-2").children(
      h.input
        .attrs({
          type: "text",
          placeholder: `${name} id`,
          "aria-label": `${name} id`,
          autocomplete: "off",
        })
        .value(typed)
        .class(
          "h-control-sm min-w-48 flex-1 rounded-md border-0 bg-(image:--jfa-field-fill) px-2 [font-family:inherit] text-[0.8125rem] inset-ring inset-ring-input placeholder:text-muted-foreground focus:inset-ring-2 focus:inset-ring-ring focus:outline-none",
        )
        .on("input", ({ value }) => Message.TypedPaste({ provider, value }))
        .on("keydown", ({ key }) =>
          key === "Enter" ? Message.ClickedBindPasted({ provider }) : undefined,
        ),
      h.button
        .attr("type", "button")
        .disabled(isBinding || typed.trim() === "")
        .on("click", Message.ClickedBindPasted({ provider }))
        .class(smallButtonClass)
        .children(isBinding ? "Binding…" : "Bind"),
      h.button
        .attr("type", "button")
        .on("click", Message.ClosedProvider({ provider }))
        .class(smallButtonClass)
        .children("Cancel"),
    ),
    !canFind(model, provider) &&
      note(h, "The MangaDex matcher needs an AniList or MAL link first, so its id is pasted."),
  );
};

const rowClass =
  "grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-border py-2.5 last:border-b-0";

/** A linked tracker or reader source, with Unlink behind an inline confirmation. */
const linkedView = (h: H, model: Model, link: ProviderLink) => {
  const { provider, externalId } = link;
  const name = providerName(provider);
  const url = isTracker(provider) ? trackerUrls[provider](externalId) : undefined;
  return h.div.class(rowClass).children(
    h.b
      .class(isTracker(provider) ? "text-[0.8125rem] font-medium" : "font-mono text-[0.8125rem]")
      .children(name),
    h.span
      .class("flex min-w-0 flex-col")
      .children(
        url === undefined
          ? h.span.class("truncate font-mono text-[0.8125rem]").children(externalId)
          : h.a
              .attrs({ href: url, target: "_blank", rel: "noreferrer" })
              .class("truncate font-mono text-[0.8125rem]")
              .children(externalId),
        link.sourceName !== undefined &&
          h.small.class("text-xs text-muted-foreground").children(`Source: ${link.sourceName}`),
      ),
    h.span.children(
      !isTombstoned(model) &&
        model.confirmUnlink !== provider &&
        h.button
          .attr("type", "button")
          .on("click", Message.AskedUnlink({ provider }))
          .class(smallButtonClass)
          .children("Unlink"),
    ),
    model.confirmUnlink === provider &&
      confirmView(
        h,
        isTracker(provider)
          ? `Unlink ${name} ${externalId}? Manifold stops syncing this entry to it.`
          : `Unlink ${name} ${externalId}? Its next read links it again, so unlink only a wrong id.`,
        {
          label: "Unlink",
          busy: "Unlinking…",
          isBusy: model.unlinking.includes(provider),
          onClick: Message.ClickedUnlink({ provider }),
        },
        Message.KeptLink(),
        "Keep",
      ),
  );
};

const trackerView = (h: H, model: Model, provider: TrackerName) => {
  const link = linkOf(model, provider);
  if (link !== undefined) {
    return linkedView(h, model, link);
  }
  const finding = model.findings[provider];
  const isPasting = model.pasting[provider] !== undefined;
  const isFindable = canFind(model, provider) && finding?.isSearching !== true && !isPasting;
  return h.div.class(rowClass).children(
    h.b.class("text-[0.8125rem] font-medium").children(trackerNames[provider]),
    h.span.class("text-[0.8125rem] text-faint").children("Not linked"),
    h.span.class("flex gap-1.5").children(
      !isTombstoned(model) && [
        isFindable &&
          h.button
            .attr("type", "button")
            .on("click", Message.ClickedFind({ provider }))
            .class(smallButtonClass)
            .children(finding === undefined ? "Find" : "Find again"),
        !isPasting &&
          h.button
            .attr("type", "button")
            .on("click", Message.ClickedPaste({ provider }))
            .class(smallButtonClass)
            .children("Paste id"),
      ],
    ),
    isPasting ? pasteView(h, model, provider) : candidatesView(h, model, provider),
  );
};

const trackersView = (h: H, model: Model) => {
  const linked = TRACKER_PROVIDERS.filter((provider) => linkOf(model, provider) !== undefined);
  return card(
    h,
    "Trackers",
    `${linked.length} of ${TRACKER_PROVIDERS.length}`,
    h.div.children(TRACKER_PROVIDERS.map((provider) => trackerView(h, model, provider))),
  );
};

/** The reader sources this entry was read on; a read links its source, so none is added here. */
const sourcesView = (h: H, model: Model) => {
  const sources = (model.detail?.entry.providers ?? []).filter((link) => !isTracker(link.provider));
  return (
    sources.length > 0 &&
    card(
      h,
      "Seen on",
      "Linked by the readers",
      h.div.children(sources.map((link) => linkedView(h, model, link))),
    )
  );
};

const progressView = (h: H, model: Model) => {
  const progress = model.detail?.entry.progress;
  if (progress === undefined) {
    return card(h, "Progress", undefined, note(h, "Nothing read yet."));
  }
  const chapter =
    progress.chapterNumber === undefined ? "Chapter ?" : `Chapter ${progress.chapterNumber}`;
  const volume = progress.volumeNumber === undefined ? "" : ` · Volume ${progress.volumeNumber}`;
  const via = progress.provider === undefined ? "" : ` on ${filterValueName(progress.provider)}`;
  return card(
    h,
    "Progress",
    undefined,
    h.p.class("m-0 text-sm tabular-nums").children(`${chapter}${volume}`),
    note(
      h,
      `Read${via}, ${when(progress.readAt)}. Progress comes from the readers and isn't edited here.`,
    ),
  );
};

const historyView = (h: H, model: Model) => {
  const events = model.detail?.events ?? [];
  return card(
    h,
    "History",
    "From the registry's list events, newest first",
    events.length === 0
      ? note(h, "No events recorded.")
      : h.ol.class("m-0 grid list-none gap-2 p-0").children(
          events.map((event) => {
            const text = describeEvent(event);
            return h.li
              .class("grid gap-x-3 text-[0.8125rem] sm:grid-cols-[11rem_minmax(0,1fr)]")
              .children(
                h.time
                  .class("font-mono text-xs text-muted-foreground")
                  .children(when(event.createdAt)),
                h.span.children(
                  h.b.class("font-medium").children(eventKindNames.get(event.kind) ?? event.kind),
                  text === "" ? "" : ` · ${text}`,
                  h.small.class("text-muted-foreground").children(` by ${event.origin}`),
                ),
              );
          }),
        ),
  );
};

const nukeView = (h: H, model: Model) => {
  if (isTombstoned(model)) {
    return undefined;
  }
  return card(
    h,
    "Nuke",
    undefined,
    model.confirmNuke
      ? confirmView(
          h,
          `Delete ${model.detail?.entry.title ?? "this entry"} from AniList and tombstone this entry? It can't be undone here.`,
          {
            label: "Nuke entry",
            busy: "Nuking…",
            isBusy: model.isNuking,
            onClick: Message.ClickedNuke(),
          },
          Message.CancelledNuke(),
          "Cancel",
        )
      : h.div
          .class("flex flex-wrap items-center gap-3")
          .children(
            h.p
              .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
              .children(
                "Deletes the AniList entry and tombstones this one, which then shows only under Status: Tombstoned.",
              ),
            h.button
              .attr("type", "button")
              .on("click", Message.AskedNuke())
              .class(cardDangerButtonClass)
              .children("Nuke entry…"),
          ),
  );
};

const headingView = (h: H, model: Model) =>
  h.span
    .class("flex min-w-0 items-baseline gap-2")
    .children(
      h.a
        .attr("href", AdminRoute.Registry.href())
        .class("text-muted-foreground no-underline hover:text-foreground hover:underline")
        .children(pageTitles.Registry),
      h.span.attr("aria-hidden", "true").class("text-faint").children("/"),
      h.span.class("truncate").children(model.detail?.entry.title ?? "Entry"),
    );

const contentView = (h: H, model: Model) => {
  if (model.detail === null) {
    return model.error === null
      ? note(h, "Loading the entry…")
      : h.div
          .attr("role", "alert")
          .class(
            "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-destructive/10 px-3 py-2.5 text-[0.8125rem]",
          )
          .children(
            icon(h, Alert02Icon, "size-5 shrink-0 text-destructive"),
            h.strong.class("font-semibold text-destructive").children("Loading the entry failed"),
            h.span.class("min-w-0").children(model.error),
          );
  }
  const { entry } = model.detail;
  return h.div
    .class("grid max-w-4xl gap-card")
    .children(
      h.div
        .class("flex flex-col gap-1")
        .children(
          h.h2
            .class("m-0 flex flex-wrap items-center gap-2 text-lg font-semibold tracking-tight")
            .children(
              entry.title,
              entry.tombstoned === true &&
                h.span.attr("data-tone", "plain").class("ui-pill").children(statusNames.tombstoned),
            ),
          h.span.class("font-mono text-xs text-faint").children(entry.id),
        ),
      listStateView(h, model, entry.state),
      trackersView(h, model),
      sourcesView(h, model),
      progressView(h, model),
      historyView(h, model),
      nukeView(h, model),
    );
};

// COMPONENT

/** The entry with what a write answered, keeping its state and progress. */
const withEntry = (model: Model, entry: RegistryEntry) =>
  model.detail === null ? null : { ...model.detail, entry: { ...model.detail.entry, ...entry } };

export const RegistryEntryPage = Html.component({
  name: "RegistryEntryPage",
  props: Schema.Struct({ id: Schema.String }),
  model: RegistryEntryModel,
  message: RegistryEntryMessage,
  events: RegistryEntryEvents,
  // Back and forward read the entry again: another page may have changed it.
  restore: false,
})
  .make({
    init: ($) =>
      $.set({
        detail: null,
        error: null,
        isLoading: true,
        draft: draftOf(undefined),
        isSaving: false,
        findings: {},
        pasting: {},
        binding: [],
        confirmUnlink: null,
        unlinking: [],
        confirmNuke: false,
        isNuking: false,
      }).run(LoadEntry.make({ id: $.props.id })),
    update: {
      // A read after a write keeps the fields being edited, and takes the rest from the API.
      GotDetail: ($, { detail }) => {
        const isEditing = changesOf($.model.detail?.entry.state, $.model.draft).length > 0;
        return $.evolve({
          detail,
          error: null,
          isLoading: false,
          draft: isEditing ? $.model.draft : draftOf(detail.entry.state),
        });
      },
      FailedLoad: ($, { error }) =>
        $.model.detail === null
          ? $.evolve({ error, isLoading: false })
          : $.evolve({ isLoading: false }).send(
              ToastProvider,
              toast("registry-entry-load", "error", "Could not read the entry again", error),
            ),
      EditedField: ($, { field, value }) =>
        $.evolve({ draft: { ...$.model.draft, [field]: value } satisfies Draft }),
      ClickedRevert: ($) => $.evolve({ draft: draftOf($.model.detail?.entry.state) }),
      ClickedSave: ($) => {
        const entry = $.model.detail?.entry;
        if (entry === undefined || $.model.isSaving || entry.tombstoned === true) {
          return $.model;
        }
        const input = patchOf(entry.id, entry.state, $.model.draft);
        return input === undefined || changesOf(entry.state, $.model.draft).length === 0
          ? $.model
          : $.evolve({ isSaving: true }).run(SaveEntryState.make({ input }));
      },
      SavedState: ($, { state }) => {
        const changes = changesOf($.model.detail?.entry.state, $.model.draft).length;
        const detail =
          $.model.detail === null
            ? null
            : { ...$.model.detail, entry: { ...$.model.detail.entry, state } };
        return $.evolve({ detail, isSaving: false, draft: draftOf(state) })
          .run(LoadEntry.make({ id: $.props.id }))
          .send(
            ToastProvider,
            toast(
              "registry-entry-save",
              "success",
              `Saved ${changes} ${changes === 1 ? "change" : "changes"}`,
              "Sent to the linked trackers.",
            ),
          );
      },
      FailedSave: ($, { error }) =>
        $.evolve({ isSaving: false }).send(
          ToastProvider,
          toast("registry-entry-save", "error", "Could not save the list state", error),
        ),
      ClickedFind: ($, { provider }) => {
        const entry = $.model.detail?.entry;
        if (entry === undefined || $.model.findings[provider]?.isSearching === true) {
          return $.model;
        }
        return $.evolve({
          findings: {
            ...$.model.findings,
            [provider]: { isSearching: true, candidates: null, error: null },
          },
          pasting: withoutKey($.model.pasting, provider),
        }).run(FindCandidates.make({ entryId: entry.id, provider, title: entry.title }));
      },
      GotCandidates: ($, { provider, candidates }) =>
        $.evolve({
          findings: {
            ...$.model.findings,
            [provider]: { isSearching: false, candidates, error: null },
          },
        }),
      FailedFind: ($, { provider, error }) =>
        $.evolve({
          findings: {
            ...$.model.findings,
            [provider]: { isSearching: false, candidates: null, error },
          },
        }),
      ClickedPaste: ($, { provider }) =>
        $.evolve({ pasting: { ...$.model.pasting, [provider]: "" } }),
      TypedPaste: ($, { provider, value }) =>
        $.evolve({ pasting: { ...$.model.pasting, [provider]: value } }),
      ClosedProvider: ($, { provider }) =>
        $.evolve({
          pasting: withoutKey($.model.pasting, provider),
          findings: withoutKey($.model.findings, provider),
        }),
      ClickedBind: ($, { provider, externalId }) => {
        const entry = $.model.detail?.entry;
        return entry === undefined || $.model.binding.includes(provider)
          ? $.model
          : $.evolve({ binding: [...$.model.binding, provider] }).run(
              BindLink.make({ entryId: entry.id, provider, externalId }),
            );
      },
      ClickedBindPasted: ($, { provider }) => {
        const entry = $.model.detail?.entry;
        const externalId = ($.model.pasting[provider] ?? "").trim();
        return entry === undefined || externalId === "" || $.model.binding.includes(provider)
          ? $.model
          : $.evolve({ binding: [...$.model.binding, provider] }).run(
              BindLink.make({ entryId: entry.id, provider, externalId }),
            );
      },
      Bound: ($, { provider, entry }) => {
        const externalId =
          entry.providers.find((link) => link.provider === provider)?.externalId ?? "";
        return $.evolve({
          detail: withEntry($.model, entry),
          binding: without($.model.binding, provider),
          pasting: withoutKey($.model.pasting, provider),
          findings: withoutKey($.model.findings, provider),
        })
          .run(LoadEntry.make({ id: $.props.id }))
          .send(
            ToastProvider,
            toast(
              `registry-entry-link-${provider}`,
              "success",
              `Linked ${trackerNames[provider]} ${externalId}`,
            ),
          );
      },
      FailedBind: ($, { provider, error }) =>
        $.evolve({ binding: without($.model.binding, provider) }).send(
          ToastProvider,
          toast(
            `registry-entry-link-${provider}`,
            "error",
            `Could not link ${trackerNames[provider]}`,
            error,
          ),
        ),
      AskedUnlink: ($, { provider }) => $.evolve({ confirmUnlink: provider }),
      KeptLink: ($) => $.evolve({ confirmUnlink: null }),
      ClickedUnlink: ($, { provider }) => {
        const entry = $.model.detail?.entry;
        return entry === undefined || $.model.unlinking.includes(provider)
          ? $.model
          : $.evolve({ unlinking: [...$.model.unlinking, provider] }).run(
              UnlinkLink.make({ entryId: entry.id, provider }),
            );
      },
      Unlinked: ($, { provider, entry }) =>
        $.evolve({
          detail: withEntry($.model, entry),
          unlinking: without($.model.unlinking, provider),
          confirmUnlink: null,
        })
          .run(LoadEntry.make({ id: $.props.id }))
          .send(
            ToastProvider,
            toast(
              `registry-entry-link-${provider}`,
              "success",
              `Unlinked ${providerName(provider)}`,
            ),
          ),
      FailedUnlink: ($, { provider, error }) =>
        $.evolve({ unlinking: without($.model.unlinking, provider) }).send(
          ToastProvider,
          toast(
            `registry-entry-link-${provider}`,
            "error",
            `Could not unlink ${providerName(provider)}`,
            error,
          ),
        ),
      AskedNuke: ($) => $.evolve({ confirmNuke: true }),
      CancelledNuke: ($) => $.evolve({ confirmNuke: false }),
      ClickedNuke: ($) => {
        const entry = $.model.detail?.entry;
        return entry === undefined || $.model.isNuking
          ? $.model
          : $.evolve({ isNuking: true }).run(NukeEntry.make({ entryId: entry.id }));
      },
      Nuked: ($, { state }) => {
        const detail =
          $.model.detail === null
            ? null
            : {
                ...$.model.detail,
                entry: {
                  ...$.model.detail.entry,
                  tombstoned: true,
                  ...(state !== null && { state }),
                },
              };
        return $.evolve({ detail, isNuking: false, confirmNuke: false })
          .run(LoadEntry.make({ id: $.props.id }))
          .send(
            ToastProvider,
            toast(
              "registry-entry-nuke",
              "success",
              "Nuked the entry",
              "It now shows only under Status: Tombstoned.",
            ),
          );
      },
      FailedNuke: ($, { error }) =>
        $.evolve({ isNuking: false }).send(
          ToastProvider,
          toast("registry-entry-nuke", "error", "Could not nuke the entry", error),
        ),
      ClickedOpenNavigation: ($) => $.emit(RegistryEntryEvents.RequestedNavigation()),
    },
    view: (h, model) =>
      frame(h, {
        title: headingView(h, model),
        onOpenNavigation: Message.ClickedOpenNavigation(),
        content: contentView(h, model),
      }),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        LoadEntry.layer,
        SaveEntryState.layer,
        FindCandidates.layer,
        BindLink.layer,
        UnlinkLink.layer,
        NukeEntry.layer,
      ).pipe(Layer.provideMerge(AdminClient.layer)),
    ),
  );
