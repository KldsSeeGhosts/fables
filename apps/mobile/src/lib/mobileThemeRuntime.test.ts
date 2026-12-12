import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { FABLES_SKY_THEME_ID } from "../features/fables-sky/fablesSkyTheme";
import {
  createMobileThemePairPatch,
  getMobileThemeColors,
  getMobileThemePreviewColors,
  MOBILE_THEME_OPTIONS,
  resolveMobileThemeIds,
  themeColorToNativeColor,
} from "./mobileTheme";
import {
  createMobileThemeRuntimeOperations,
  getMobileUniwindThemeName,
  type MobileThemeRuntimeState,
} from "./mobileThemeRuntime";

const initialState: MobileThemeRuntimeState = {
  baseFontSize: 16,
  fontId: "dm-sans",
  monoFontId: "system",
  themeAppearance: "light",
  themeMode: "system",
};

describe("mobileThemeRuntime", () => {
  it("applies the Fables settings option to the sky and palette in both appearances", () => {
    const choices = MOBILE_THEME_OPTIONS.filter((option) => option.label === "Fables");
    expect(choices).toHaveLength(1);
    const fables = choices[0]!;
    const themeIds = resolveMobileThemeIds(createMobileThemePairPatch(fables.id));

    for (const appearance of ["light", "dark"] as const) {
      expect(getMobileUniwindThemeName(themeIds[appearance], appearance)).toBe(
        `ksg-salon-${appearance}`,
      );
      const colors = getMobileThemeColors("ksg-salon", appearance);
      expect(getMobileThemePreviewColors(fables.id, appearance)).toEqual({
        canvas: themeColorToNativeColor(colors.canvas),
        accent: themeColorToNativeColor(colors.accent),
        messageAction: themeColorToNativeColor(colors.messageAction),
      });
    }
    expect(fables.id).toBe(FABLES_SKY_THEME_ID);
    expect(MOBILE_THEME_OPTIONS.filter((option) => option.id === fables.id)).toHaveLength(1);
  });

  it("hydrates text variables and clears the native appearance override", () => {
    const operations = createMobileThemeRuntimeOperations(null, initialState);
    const variableOperations = operations.filter(
      (operation) => operation.kind === "update-text-variables",
    );

    expect(variableOperations).toHaveLength(20);
    expect(variableOperations.at(-1)?.themeName).toBe("ksg-salon-dark");
    expect(operations.at(-1)).toEqual({
      kind: "set-appearance-mode",
      appearance: "light",
      themeMode: "system",
    });
  });

  it("lets system appearance changes flow through the root ScopedTheme only", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      themeAppearance: "dark",
    });

    expect(operations).toEqual([]);
  });

  it("updates text variables for every theme without switching palettes", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      baseFontSize: 18,
    });

    expect(operations).toHaveLength(20);
    expect(operations.every((operation) => operation.kind === "update-text-variables")).toBe(true);
    expect(operations.at(-1)).toMatchObject({
      kind: "update-text-variables",
      themeName: "ksg-salon-dark",
    });
  });

  it("swaps the font family variables when the font changes", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      fontId: "system",
    });

    expect(operations[0]).toMatchObject({
      kind: "update-text-variables",
      variables: { "--font-sans": "System", "--font-medium": "System", "--font-bold": "System" },
    });
  });

  it("swaps the mono family variable when the mono font changes", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      monoFontId: "meslo",
    });

    expect(operations[0]).toMatchObject({
      kind: "update-text-variables",
      variables: { "--font-mono": "MesloLGS-NF-Regular" },
    });
  });
});
