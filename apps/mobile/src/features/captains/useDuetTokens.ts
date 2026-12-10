import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { duetDetailsSky, duetSkyTokens } from "./chorusSky";
import { resolveDuetTokens, type DuetTokens } from "./duetTokens";

export function useDuetTokens(): DuetTokens {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  return resolveDuetTokens(themeId, themeAppearance, themeVariables);
}

/** Duet tokens for ink drawn over the Duet home's sky. */
export function useDuetSkyTokens(): DuetTokens {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  return duetSkyTokens(
    resolveDuetTokens(themeId, themeAppearance, themeVariables),
    themeAppearance,
  );
}

/** The Duet details' deep dusk band, meters card and chip. */
export function useDuetDetailsSky() {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  return duetDetailsSky(
    resolveDuetTokens(themeId, themeAppearance, themeVariables),
    themeAppearance,
  );
}
