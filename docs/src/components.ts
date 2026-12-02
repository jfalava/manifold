/**
 * MDX globals registry — components available inside MDX without `import`.
 * Wired via `<Content components={components} />` in `[...slug].astro`.
 * Add new components here as you build (or install) them.
 */

import { Aside } from "@jfalava/ui-astro/ui/aside";
import Render from "./components/Render.astro";
import { Card } from "@jfalava/ui-astro/ui/card";
import { CardGrid } from "@jfalava/ui-astro/ui/card-grid";
import PackageLicenses from "./components/PackageLicenses.astro";
import { PackageManagers } from "@jfalava/ui-astro/ui/package-managers";
import { Step, Steps } from "@jfalava/ui-astro/ui/steps";
import { Tabs, TabItem } from "@jfalava/ui-astro/ui/tabs";

export const components = {
  Aside,
  Card,
  CardGrid,
  PackageLicenses,
  PackageManagers,
  Render,
  Step,
  Steps,
  TabItem,
  Tabs,
};
