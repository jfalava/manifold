import type { Html } from "effect/ui/html";

/** A Hugeicons icon's SVG elements, such as `@hugeicons/core-free-icons/Menu01Icon`. */
export type IconData = ReadonlyArray<readonly [string, Readonly<Record<string, string | number>>]>;

/** Hugeicons write attributes in camelCase (`strokeWidth`); SVG reads them hyphenated. */
const hyphenated = (name: string) =>
  name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

/**
 * A Hugeicons icon, decoration only: the control around it carries the name. It is 1em square
 * unless a class sizes it. @jfalava/ui-effect-ui draws its own icons the same way.
 */
export const icon = <M>(h: Html.H<M>, data: IconData, className?: string) =>
  h.svg
    .attrs({
      xmlns: "http://www.w3.org/2000/svg",
      viewBox: "0 0 24 24",
      width: "1em",
      height: "1em",
      fill: "none",
      "aria-hidden": "true",
    })
    .class(className)
    .children(
      data.map(([tag, attributes]) =>
        h
          .el(tag)
          .attrs(
            Object.fromEntries(
              Object.entries(attributes).flatMap(([name, value]) =>
                name === "key" ? [] : [[hyphenated(name), String(value)]],
              ),
            ),
          ),
      ),
    );
