import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { FABLES_SKY_THEME_ID, fablesSkyTokens } from "../fables-sky/fablesSkyTheme";
import { duetDetailsSky, duetSkyTokens } from "./chorusSky";
import { resolveDuetTokens, type DuetTokens } from "./duetTokens";

export function useDuetTokens(): DuetTokens {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  return resolveDuetTokens(themeId, themeAppearance, themeVariables);
}

/** Duet tokens for ink drawn over the Duet home's sky, or Fables' aurora. */
export function useDuetSkyTokens(): DuetTokens {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  const tokens = resolveDuetTokens(themeId, themeAppearance, themeVariables);
  return themeId === FABLES_SKY_THEME_ID
    ? fablesSkyTokens(tokens, themeAppearance)
    : duetSkyTokens(tokens, themeAppearance);
}

/** The Duet details' deep dusk band, meters card and chip. */
export function useDuetDetailsSky() {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  return duetDetailsSky(
    resolveDuetTokens(themeId, themeAppearance, themeVariables),
    themeAppearance,
  );
}
