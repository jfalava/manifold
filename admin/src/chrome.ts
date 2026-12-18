import { Schema, Stream } from "effect";

/**
 * The admin's own preferences, in localStorage: the colour mode and the collapsed sidebar.
 * index.html applies the mode before first paint with the same keys, so keep the two in step.
 * ui-brand draws dark values under `[data-mode="dark"]`; "system" follows the OS.
 */

export const ThemeMode = Schema.Literals(["light", "dark", "system"]);
export type ThemeMode = typeof ThemeMode.Type;

const themeKey = "theme-mode";
const railKey = "admin-rail";
const darkQuery = "(prefers-color-scheme: dark)";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing: the choice lasts this visit.
  }
};

export const readThemeMode = (): ThemeMode => {
  const stored = read(themeKey);
  return stored === "light" || stored === "dark" ? stored : "system";
};

export const readRailCollapsed = () => read(railKey) === "collapsed";

/** Paint `mode` on <html>, resolving "system" against the OS now. */
export const applyThemeMode = (mode: ThemeMode) => {
  const resolved =
    mode === "system" ? (window.matchMedia(darkQuery).matches ? "dark" : "light") : mode;
  document.documentElement.dataset.mode = resolved;
  document.documentElement.style.colorScheme = resolved;
};

export const saveThemeMode = (mode: ThemeMode) => {
  write(themeKey, mode);
  applyThemeMode(mode);
};

export const saveRailCollapsed = (isCollapsed: boolean) =>
  write(railKey, isCollapsed ? "collapsed" : "expanded");

/** Every time the OS switches between light and dark. */
export const systemThemeChanges = Stream.suspend(() =>
  Stream.fromEventListener(window.matchMedia(darkQuery), "change"),
);

/** The mode the theme button switches to next. */
const nextModes: Record<ThemeMode, ThemeMode> = { system: "light", light: "dark", dark: "system" };

export const nextThemeMode = (mode: ThemeMode) => nextModes[mode];
