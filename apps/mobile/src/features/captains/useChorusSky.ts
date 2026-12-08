import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { chorusSkyColors } from "./chorusSky";

export function useChorusSky() {
  const { themeAppearance } = useAppearancePreferences();
  return chorusSkyColors(themeAppearance);
}
