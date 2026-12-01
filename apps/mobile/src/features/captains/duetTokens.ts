import type { MobileThemeAppearance } from "../../lib/mobileTheme";

/**
 * The mobile mirror of web's ksg-salon Duet tokens. Components read this one set rather than
 * inventing local values; keep it in step with apps/web/src/themes/ksg-salon.css.
 * Mobile panes share one surface, so `sidebar` matches `background` here.
 */
export const DUET_TOKENS = {
  light: {
    background: "#f8f8f6",
    sidebar: "#f8f8f6",
    foreground: "#141413",
    muted: "#6b6a64",
    placeholder: "#73726c",
    meta: "#6b6a64",
    hairline: "#e6e5e1",
    row: "#ebeae6",
    card: "#efeee9",
    cardHover: "#e9e8e3",
    cardActive: "#e5e4df",
    cardMuted: "#5f5e58",
    icon: "#6b6a64",
    bubble: "#ededeb",
    userBubble: "#ba5936",
    ready: "#1e7d2c",
    needsInput: "#9f7832",
    needsInputRing: "#a98546",
    working: "#d97757",
    workingText: "#a9502f",
    needsInputText: "#86621f",
    failed: "#bf4d43",
    link: "#2f67b3",
    panelBorder: "#e4e3df",
    composer: "#fcfcfa",
    codeBackground: "#f2f1ed",
    line: "#141413",
    badgeForeground: "#ffffff",
    creatureWhite: "#ffffff",
    creatureBlack: "#000000",
    panelShadow: "0 1px 2px rgba(0, 0, 0, 0.04), 0 10px 28px -14px rgba(0, 0, 0, 0.14)",
  },
  dark: {
    background: "#0b0b0b",
    sidebar: "#0b0b0b",
    foreground: "#f2f1ed",
    muted: "#a8a69e",
    placeholder: "#95938b",
    meta: "#9a9890",
    hairline: "#222222",
    row: "#404040",
    card: "#262626",
    cardHover: "#2e2e2e",
    cardActive: "#333333",
    cardMuted: "#a8a69e",
    icon: "#a8a69e",
    bubble: "#232323",
    userBubble: "#562412",
    ready: "#57b565",
    needsInput: "#e3b866",
    needsInputRing: "#d6a34a",
    working: "#d97757",
    workingText: "#e8957a",
    needsInputText: "#e3b866",
    failed: "#e0695e",
    link: "#74aef3",
    panelBorder: "#2e2e2e",
    composer: "#282828",
    codeBackground: "#141414",
    line: "#f2f1ed",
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
