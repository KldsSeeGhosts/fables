import type { MobileThemeAppearance } from "../../lib/mobileTheme";

/**
 * The mobile mirror of web's ksg-salon Duet tokens. Components read this one set rather than
 * inventing local values; keep it in step with apps/web/src/themes/ksg-salon.css.
 * Mobile panes share one surface, so `sidebar` matches `background` here.
 */
export const DUET_TOKENS = {
  light: {
    background: "#ffffff",
    sidebar: "#ffffff",
    foreground: "#242424",
    muted: "#737373",
    placeholder: "#9a9a9a",
    meta: "#838383",
    hairline: "#ebebeb",
    row: "#ededed",
    card: "#f6f6f6",
    cardHover: "#efefef",
    cardActive: "#ededed",
    cardMuted: "#6b6b6b",
    icon: "#8a8a8a",
    bubble: "#f2f2f2",
    ready: "#1e7d2c",
    needsInput: "#9f7832",
    needsInputRing: "#a98546",
    working: "#d97757",
    workingText: "#a9502f",
    needsInputText: "#86621f",
    failed: "#bf4d43",
    link: "#2f67b3",
    pillForeground: "#555555",
    panelBorder: "#e6e6e6",
    composer: "#ffffff",
    codeBackground: "#f5f5f5",
    line: "#141413",
    badgeForeground: "#ffffff",
    creatureWhite: "#ffffff",
    creatureBlack: "#000000",
    panelShadow: "0 1px 2px rgba(0, 0, 0, 0.04), 0 10px 28px -14px rgba(0, 0, 0, 0.14)",
  },
  dark: {
    background: "#191919",
    sidebar: "#191919",
    foreground: "#e3e3e3",
    muted: "#8a8a8a",
    placeholder: "#7d7d7d",
    meta: "#838383",
    hairline: "#262626",
    row: "#2b2b2b",
    card: "#222222",
    cardHover: "#282828",
    cardActive: "#2b2b2b",
    cardMuted: "#959595",
    icon: "#8a8a8a",
    bubble: "#252525",
    ready: "#57b565",
    needsInput: "#e3b866",
    needsInputRing: "#d6a34a",
    working: "#d97757",
    workingText: "#e8957a",
    needsInputText: "#e3b866",
    failed: "#e0695e",
    link: "#8db8ee",
    pillForeground: "#a3a3a3",
    panelBorder: "#333333",
    composer: "#282828",
    codeBackground: "#141414",
    line: "#ececec",
    badgeForeground: "#141413",
    creatureWhite: "#ffffff",
    creatureBlack: "#000000",
    panelShadow: "0 1px 2px rgba(0, 0, 0, 0.3), 0 12px 32px -14px rgba(0, 0, 0, 0.55)",
  },
} as const satisfies Record<MobileThemeAppearance, Record<string, string>>;

export type DuetTokens = Readonly<Record<keyof (typeof DUET_TOKENS)["light"], string>>;

export function duetTokensForAppearance(appearance: MobileThemeAppearance): DuetTokens {
  return DUET_TOKENS[appearance];
}
