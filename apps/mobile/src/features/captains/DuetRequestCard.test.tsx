import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PressableProps } from "react-native";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    children,
    style,
  }: PressableProps) => {
    const layout = typeof style === "function" ? style({ pressed: false }) : style;
    return (
      <button
        aria-label={accessibilityLabel}
        aria-checked={
          accessibilityState?.checked === "mixed" ? undefined : accessibilityState?.checked
        }
        aria-expanded={accessibilityState?.expanded}
        disabled={accessibilityState?.disabled}
        role={accessibilityRole}
        style={layout as React.CSSProperties}
        type="button"
      >
        {typeof children === "function" ? children({ pressed: false }) : children}
      </button>
    );
  },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));

import { DuetRequestPill } from "./DuetRequestCard";

it("gives compact and disabled choice controls a named 44-point touch target", () => {
  const markup = renderToStaticMarkup(
    <>
      <DuetRequestPill compact label="Show more" expanded={false} onPress={() => undefined} />
      <DuetRequestPill label="Nightly" role="radio" checked disabled onPress={() => undefined} />
    </>,
  );
  const [expand, choice] = new DOMParser()
    .parseFromString(markup, "text/html")
    .querySelectorAll("button");
  for (const button of [expand, choice]) {
    expect(button?.style.minHeight).toBe("44px");
    expect(button?.style.minWidth).toBe("44px");
  }
  expect(expand?.getAttribute("aria-label")).toBe("Show more");
  expect(expand?.getAttribute("aria-expanded")).toBe("false");
  expect(choice?.getAttribute("aria-label")).toBe("Nightly");
  expect(choice?.getAttribute("role")).toBe("radio");
  expect(choice?.getAttribute("aria-checked")).toBe("true");
  expect(choice?.disabled).toBe(true);
});
