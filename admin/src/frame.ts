import Menu01Icon from "@hugeicons/core-free-icons/Menu01Icon";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { icon } from "./icon";

export type FrameConfig<M, R = never> = Readonly<{
  /** The page's name, or a trail of links ending in it. */
  title: View.Input<M>;
  /** Opens the sidebar's drawer on phones. */
  onOpenNavigation: M;
  /** The page's search, beside the title; it takes its own row on phones. */
  search?: View.Input<M>;
  content: View.Input<M, R>;
}>;

const Signature = Html.customElement({ tag: "jfa-signature" });

/**
 * A page beside the sidebar: the sticky header with the drawer button, the title and the page's
 * search, then the page in `main`. The root draws it for pages without state of their own; a page
 * with its own search draws it, so the search's state stays in the page.
 */
export const frame = <M, R>(h: Html.H<M>, config: FrameConfig<M, R>) =>
  h.div.class("min-w-0").children(
    h.header.class("sticky top-0 z-20 bg-(image:--jfa-header-fill)").children(
      h.div
        .class(
          "mx-auto flex min-h-14 w-full max-w-screen-2xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:px-6 md:flex-nowrap lg:px-8",
        )
        .children(
          h.button
            .attrs({ type: "button", "aria-label": "Open navigation", "aria-haspopup": "dialog" })
            .on("click", config.onOpenNavigation)
            .class(
              "-ml-2 grid size-control-lg place-items-center rounded-md text-muted-foreground hover:bg-raised hover:text-foreground md:hidden",
            )
            .children(icon(h, Menu01Icon, "size-5")),
          h.h1
            .class("truncate text-sm font-semibold tracking-tight text-heading")
            .children(config.title),
          config.search !== undefined &&
            h.div
              .class("order-last flex basis-full md:order-none md:basis-auto md:flex-1")
              .children(config.search),
        ),
    ),
    h.main
      .attr("id", "content")
      .class("mx-auto w-full max-w-screen-2xl px-4 py-6 sm:px-6 lg:px-8")
      .children(config.content),
    h.footer.class("mx-auto w-full max-w-screen-2xl px-4 sm:px-6 lg:px-8").children(
      Signature(h).children(
        h.button.attrs({
          type: "button",
          "aria-label": "Animate Jorge Fernando Álava’s signature",
        }),
      ),
    ),
  );
