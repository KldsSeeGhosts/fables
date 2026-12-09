import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { duetSkyTokens } from "./chorusSky";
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
