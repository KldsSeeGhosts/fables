import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { resolveDuetTokens, type DuetTokens } from "./duetTokens";

export function useDuetTokens(): DuetTokens {
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  return resolveDuetTokens(themeId, themeAppearance, themeVariables);
}
