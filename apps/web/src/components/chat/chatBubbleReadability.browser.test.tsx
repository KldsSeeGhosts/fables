import { converter } from "culori/fn";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import { render } from "../../../test/render";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

const toRgb = converter("rgb");

function channels(color: string): number[] {
  const rgb = toRgb(color)!;
  return [rgb.r, rgb.g, rgb.b].map((channel) => channel * 255);
}

function contrast(first: readonly number[], second: readonly number[]): number {
  const luminance = (rgb: readonly number[]) => {
    const [r, g, b] = rgb.map((channel) => {
      const srgb = Math.min(1, Math.max(0, channel / 255));
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

/** The bubble's painted fill, read through a probe so gradients and vars resolve. */
function fillOf(bubble: Element, variable = "--bubble-fill"): number[] {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${variable})`;
  bubble.append(probe);
  try {
    return channels(getComputedStyle(probe).backgroundColor);
  } finally {
    probe.remove();
  }
}

/** Restores the default theme when the test that switched it ends. */
function themeSwitch(): Disposable {
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("dark");
      applyThemePalette("system", "light");
    },
  };
}

function Bubble(props: { readonly kind: "user" | "assistant" }) {
  return (
    <div
      data-bubble-kind={props.kind}
      className={
        props.kind === "user" ? "surface-bubble duet-user-bubble" : "duet-assistant-bubble"
      }
      style={
        props.kind === "assistant" ? { background: "var(--duet-assistant-bubble)" } : undefined
      }
    >
      <div className="chat-markdown">
        <p>
          Review PR{" "}
          <ContextChip kind="pr-open" render={<button type="button" />}>
            <PullRequestGlyph.pullRequest />
            <ContextChipLabel>#36</ContextChipLabel>
          </ContextChip>{" "}
          and <a href="https://example.com">the notes</a> with <code>vp test</code>.
        </p>
        <blockquote>
          <p>A quoted line</p>
        </blockquote>
      </div>
    </div>
  );
}

// Salon's rust user bubble once drew PR references in their green state tone.
it.each(["system", ...BUILT_IN_THEME_IDS])(
  "keeps PR references, links and code readable on both bubbles in %s",
  async (theme) => {
    using _theme = themeSwitch();
    await using screen = await render(
      <div data-chat-bubbles="">
        {/* Theme switches would otherwise be read mid colour transition. */}
        <style>{"* { transition: none !important; }"}</style>
        <Bubble kind="user" />
        <Bubble kind="assistant" />
      </div>,
    );
    for (const appearance of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", appearance === "dark");
      applyThemePalette(theme, appearance);
      for (const kind of ["user", "assistant"] as const) {
        const bubble = screen.container.querySelector(`[data-bubble-kind="${kind}"]`)!;
        const fill =
          kind === "user" ? fillOf(bubble) : channels(getComputedStyle(bubble).backgroundColor);
        const where = `${theme} ${appearance} ${kind}`;
        const chip = bubble.querySelector<HTMLElement>('[data-slot="context-chip"]')!;
        const label = chip.querySelector('[data-slot="context-chip-label"]')!;
        const icon = chip.querySelector("svg")!;
        for (const [part, element] of [
          ["PR label", label],
          ["PR icon", icon],
          ["link", bubble.querySelector("a")!],
          ["code", bubble.querySelector("code")!],
          ["quote", bubble.querySelector("blockquote")!],
        ] as const) {
          const ink = channels(getComputedStyle(element).color);
          expect(contrast(ink, fill), `${where} ${part}`).toBeGreaterThanOrEqual(4.5);
        }
        if (kind === "user") {
          const chipFill = channels(getComputedStyle(chip).backgroundColor);
          const labelInk = channels(getComputedStyle(label).color);
          expect(contrast(labelInk, chipFill), `${where} PR chip fill`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  },
);
