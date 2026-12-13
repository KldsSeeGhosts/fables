import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";
import {
  FABLES_DAYLIGHT_DUET,
  flattenThemeColor,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeVariables,
} from "../../lib/mobileTheme";

export type DuetTokens = Readonly<ReturnType<typeof computeDuetTokens>>;

const duetTokensCache = new WeakMap<MobileThemeVariables, Map<string, DuetTokens>>();

export function resolveDuetTokens(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  theme: MobileThemeVariables,
): DuetTokens {
  const key = `${themeId}\0${appearance}`;
  let byTheme = duetTokensCache.get(theme);
  const cached = byTheme?.get(key);
  if (cached !== undefined) return cached;
  const resolved = Object.freeze(computeDuetTokens(themeId, appearance, theme));
  byTheme ??= new Map<string, DuetTokens>();
  byTheme.set(key, resolved);
  duetTokensCache.set(theme, byTheme);
  return resolved;
}

function computeDuetTokens(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  theme: MobileThemeVariables,
) {
  const overrides =
    themeId === "ksg-salon" && appearance === "light"
      ? FABLES_DAYLIGHT_DUET
      : BUILT_IN_THEMES.find((theme) => theme.id === themeId)?.mobile?.duet?.[appearance];
  const tokens = { ...defaultDuetTokens(appearance, theme), ...overrides };
  const sidebar = flattenThemeColor(tokens.sidebar, tokens.background);
  const row = flattenThemeColor(tokens.row, sidebar);
  const card = flattenThemeColor(tokens.card, tokens.background);
  const cardActive = flattenThemeColor(tokens.cardActive, tokens.background);
  const statusSurfaces = [tokens.background, sidebar, row, card];
  return {
    ...tokens,
    panelFill: flattenThemeColor(tokens.panelFill, tokens.background),
    cardMuted: themeColorWithContrast(tokens.cardMuted, [...statusSurfaces, cardActive]),
    readyText: themeColorWithContrast(tokens.ready, statusSurfaces),
    failedText: themeColorWithContrast(tokens.failed, statusSurfaces),
    workingText: themeColorWithContrast(tokens.workingText, statusSurfaces),
    needsInputText: themeColorWithContrast(tokens.needsInputText, statusSurfaces),
    badgeForeground: themeColorWithContrast(tokens.badgeForeground, tokens.needsInput),
  };
}

function defaultDuetTokens(appearance: MobileThemeAppearance, theme: MobileThemeVariables) {
  return {
    ready: appearance === "light" ? "#1e7d2c" : "#57b565",
    creatureWhite: "#ffffff",
    creatureBlack: "#000000",
    panelShadow:
      appearance === "light"
        ? "0 1px 2px rgba(0, 0, 0, 0.04), 0 10px 28px -14px rgba(0, 0, 0, 0.14)"
        : "0 1px 2px rgba(0, 0, 0, 0.3), 0 12px 32px -14px rgba(0, 0, 0, 0.55)",
    background: theme["--color-screen"],
    sidebar: theme["--color-drawer"],
    foreground: theme["--color-foreground"],
    muted: theme["--color-foreground-muted"],
    placeholder: theme["--color-placeholder"],
    meta: theme["--color-foreground-secondary"],
    hairline: theme["--color-border"],
    row: theme["--color-thread-selected"],
    card: theme["--color-grouped-card"],
    cardHover: theme["--color-thread-hover"],
    cardActive: theme["--color-thread-selected"],
    cardMuted: theme["--color-foreground-secondary"],
    icon: theme["--color-icon-muted"],
    bubble: theme["--color-user-bubble"],
    userBubble: theme["--color-primary"],
    needsInput: theme["--color-warning-foreground"],
    needsInputRing: theme["--color-warning-foreground"],
    working: theme["--color-primary"],
    workingText: theme["--color-primary-text"],
    needsInputText: theme["--color-warning-foreground"],
    failed: theme["--color-danger-foreground"],
    link: theme["--color-md-link"],
    panelFill: theme["--color-composer-surface"],
    panelBorder: theme["--color-border"],
    composer: theme["--color-composer-surface"],
    codeBackground: theme["--color-md-code-bg"],
    line: theme["--color-foreground"],
    badgeForeground: theme["--color-screen"],
  };
}
