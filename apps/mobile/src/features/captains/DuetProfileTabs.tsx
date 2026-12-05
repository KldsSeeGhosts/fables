import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";

export type DuetProfileTab = "now" | "library";

/** Profile pills draw 36pt tall; this slop brings their touch target to 44pt. */
export const PROFILE_PILL_HIT_SLOP = { top: 4, bottom: 4 } as const;

const VISUAL_HEIGHT = 32;
const TARGET_HEIGHT = 44;
const BAND = (TARGET_HEIGHT - VISUAL_HEIGHT) / 2;

/**
 * Now and Library as a compact 32pt control in a 44pt touch row. The native control can't take
 * touches outside its bounds, so hidden bands above and below select the same segment; the
 * control itself still announces the tabs and their selected state.
 */
export function DuetProfileTabs(props: {
  readonly selected: DuetProfileTab;
  readonly onSelect: (tab: DuetProfileTab) => void;
}) {
  const gt = useGT();
  const options = [
    { value: "now", label: gt({ context: "Duet profile tab" })`Now` },
    { value: "library", label: gt({ context: "Duet profile tab" })`Library` },
  ] as const;
  const band = (edge: "top" | "bottom") => (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute inset-x-0 flex-row"
      style={{ [edge]: 0, height: BAND }}
    >
      {options.map((option) => (
        <Pressable
          key={option.value}
          accessible={false}
          testID={`duet-profile-tab-band-${edge}-${option.value}`}
          onPress={() => props.onSelect(option.value)}
          className="flex-1"
        />
      ))}
    </View>
  );
  return (
    // The bands sit in the gaps the compact control already had, so the layout doesn't move.
    <View
      className="justify-center"
      style={{ minHeight: TARGET_HEIGHT, marginTop: -BAND, marginBottom: 4 - BAND }}
    >
      <SegmentedControl
        options={options}
        selected={props.selected}
        onSelect={props.onSelect}
        size="compact"
        role="tab"
      />
      {band("top")}
      {band("bottom")}
    </View>
  );
}
