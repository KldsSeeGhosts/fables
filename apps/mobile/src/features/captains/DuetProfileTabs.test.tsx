import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PressableProps, ViewProps } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import type { SegmentedControlProps } from "../../components/ui/SegmentedControl.types";

const presses = vi.hoisted(() => new Map<string, () => void>());

vi.mock("react-native", () => ({
  View: ({ children, style, accessibilityElementsHidden }: ViewProps) => (
    <div
      data-a11y-hidden={accessibilityElementsHidden ? "" : undefined}
      style={style as React.CSSProperties}
    >
      {children as ReactNode}
    </div>
  ),
  Pressable: ({ testID, onPress }: PressableProps) => {
    if (testID) presses.set(testID, () => onPress?.({} as never));
    return <span data-testid={testID} />;
  },
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: SegmentedControlProps<string>) => (
    <div
      role="tablist"
      data-size={props.size}
      data-selected={props.selected}
      data-role={props.role}
      style={{ height: 32 }}
    >
      {props.options.map((option) => option.label).join(",")}
    </div>
  ),
}));

import { DuetProfileTabs, PROFILE_PILL_HIT_SLOP } from "./DuetProfileTabs";

it("keeps the compact Now/Library control in a 44-point touch row", () => {
  const onSelect = vi.fn();
  const markup = renderToStaticMarkup(<DuetProfileTabs selected="library" onSelect={onSelect} />);
  const root = new DOMParser().parseFromString(markup, "text/html").body.firstElementChild;
  const row = root as HTMLElement;
  expect(row.style.minHeight).toBe("44px");
  // The bands overlap the gaps around the old 32pt control, so the layout keeps its height.
  expect(row.style.marginTop).toBe("-6px");
  expect(row.style.marginBottom).toBe("-2px");

  const control = row.querySelector('[role="tablist"]');
  expect(control?.getAttribute("data-size")).toBe("compact");
  expect(control?.getAttribute("data-role")).toBe("tab");
  expect(control?.getAttribute("data-selected")).toBe("library");
  expect(control?.textContent).toBe("Now,Library");

  const bands = row.querySelectorAll<HTMLElement>("[data-a11y-hidden]");
  expect([...bands].map((band) => band.style.height)).toEqual(["6px", "6px"]);
  presses.get("duet-profile-tab-band-top-now")?.();
  presses.get("duet-profile-tab-band-bottom-library")?.();
  expect(onSelect.mock.calls).toEqual([["now"], ["library"]]);
});

it("brings the 36-point profile pills to a 44-point target", () => {
  expect(36 + PROFILE_PILL_HIT_SLOP.top + PROFILE_PILL_HIT_SLOP.bottom).toBe(44);
});
