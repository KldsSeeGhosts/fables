import { HTML_RENDER_DEFAULT_FONTS, htmlRenderTheme } from "@t3tools/shared/htmlRender";
import { RegistryContext } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { use, useEffect, useSyncExternalStore } from "react";

import { appearanceFontStack } from "../appearanceFonts";
import { useServerConfigs } from "../state/entities";
import { previewEnvironment } from "../state/preview";
import {
  getStockThemeColors,
  getThemeColorVariable,
  getThemeColorsForMode,
  getThemeDefinition,
  resolveThemeHalf,
  subscribeToCustomThemes,
  themeColorToHex,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeHalves,
  type ThemePreference,
} from "../themePalette";
import { useClientSettings } from "./useSettings";
import { useTheme } from "./useTheme";

function resolveActiveThemeColors(
  theme: ThemePreference,
  halves: ThemeHalves | null,
  appearance: ThemeAppearance,
) {
  const definition = getThemeDefinition(resolveThemeHalf(theme, halves, appearance));
  return definition === null
    ? getStockThemeColors(appearance)
    : (getThemeColorsForMode(definition, appearance) ?? definition.colors);
}

function renderColors(colors: ThemeColors) {
  // Web Daylight overrides the shared mobile palette in ksg-salon.css.
  const root = typeof document === "undefined" ? undefined : document.documentElement;
  const styles = root?.dataset.themeId === "ksg-salon" ? getComputedStyle(root) : undefined;
  return Object.fromEntries(
    THEME_COLOR_ROLES.map((role) => {
      const color = styles?.getPropertyValue(getThemeColorVariable(role)).trim() || colors[role];
      return [role, themeColorToHex(color) ?? colors[role]];
    }),
  ) as ThemeColors;
}

export function useHtmlRenderTheme() {
  const { theme, resolvedTheme, themeHalves } = useTheme();
  // Custom and published palettes can be edited in place, under an unchanged preference.
  const colors = useSyncExternalStore(
    subscribeToCustomThemes,
    () => resolveActiveThemeColors(theme, themeHalves, resolvedTheme),
    () => getStockThemeColors(resolvedTheme),
  );
  const sans = useClientSettings((settings) => settings.fontFamilySans);
  const mono = useClientSettings((settings) => settings.fontFamilyCode);
  return htmlRenderTheme(renderColors(colors), resolvedTheme, {
    sans: appearanceFontStack(sans, HTML_RENDER_DEFAULT_FONTS.sans),
    mono: appearanceFontStack(mono, HTML_RENDER_DEFAULT_FONTS.mono),
  });
}

export function useThreadHtmlPreviewTheme(threadRef: ScopedThreadRef) {
  const theme = useHtmlRenderTheme();
  const registry = use(RegistryContext);
  const enabled =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities.htmlPreviewTheme ===
    true;
  const atom = previewEnvironment.htmlPreviewTheme(threadRef);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the current theme with the environment for thread previews
  useEffect(() => {
    if (!enabled) return;
    registry.set(atom, theme);
    return registry.mount(atom);
  }, [atom, enabled, registry, theme]);
}
