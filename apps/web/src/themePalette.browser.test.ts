import { converter } from "culori/fn";
import { describe, expect, it } from "vite-plus/test";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";

import "~/index.css";
import {
  captureElementPixels,
  contrastRatio as paintedContrastRatio,
  samplePaintedPixels,
} from "../test/paintedContrast";
import { applyThemePalette, getStandardPaintedThemeColors } from "./themePalette";

const toRgb = converter("rgb");

function paintedChannels(
  variable: string,
  canvas: readonly number[] = [0, 0, 0],
  parent: HTMLElement = document.body,
): number[] {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${variable})`;
  parent.append(probe);
  try {
    const color = toRgb(getComputedStyle(probe).backgroundColor)!;
    const alpha = color.alpha ?? 1;
    return [color.r, color.g, color.b].map(
      (channel, index) => (channel * alpha + (canvas[index]! / 255) * (1 - alpha)) * 255,
    );
  } finally {
    probe.remove();
  }
}

function relativeLuminance(channels: readonly number[]): number {
  const [red, green, blue] = channels.map((channel) => {
    const srgb = Math.min(1, Math.max(0, channel / 255));
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function contrastRatio(ink: readonly number[], surface: readonly number[]): number {
  const first = relativeLuminance(ink);
  const second = relativeLuminance(surface);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

describe("standard painted theme colors", () => {
  it("match the chip surfaces index.css paints", () => {
    const root = document.documentElement;
    try {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        const colors = getStandardPaintedThemeColors(appearance);
        const canvas = paintedChannels("--background");
        for (const [variable, role] of [
          ["--background", "canvas"],
          ["--card", "surface"],
          ["--surface-raised", "surfaceRaised"],
          ["--message-surface", "messageSurface"],
        ] as const) {
          const expected = toRgb(colors[role])!;
          const painted = paintedChannels(variable, canvas);
          [expected.r, expected.g, expected.b].forEach((channel, index) => {
            expect(Math.abs(channel * 255 - painted[index]!), `${appearance} ${role}`).toBeLessThan(
              1.5,
            );
          });
        }
      }
    } finally {
      root.classList.remove("dark");
    }
  });
});

it.each(["system", ...BUILT_IN_THEME_IDS])(
  "paints readable accent bubble links and chips in %s",
  async (theme) => {
    const root = document.documentElement;
    const column = document.createElement("div");
    column.dataset.chatColumn = "";
    const scroll = document.createElement("div");
    scroll.className = "messages-timeline-scroll";
    const conversation = document.createElement("div");
    conversation.dataset.chatBubbles = "";
    const bubble = document.createElement("div");
    bubble.className = "surface-bubble duet-user-bubble";
    bubble.style.width = "320px";
    bubble.style.height = "84px";
    const markdown = document.createElement("div");
    markdown.className = "chat-markdown";
    const link = document.createElement("a");
    markdown.append(link);
    bubble.append(markdown);
    conversation.append(bubble);
    scroll.append(conversation);
    column.append(scroll);
    document.body.append(column);
    try {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        applyThemePalette(theme, appearance);
        const color = toRgb(getComputedStyle(link).color)!;
        const linkInk = [color.r, color.g, color.b].map((channel) => channel * 255) as [
          number,
          number,
          number,
        ];
        const painted = await captureElementPixels(bubble);
        const fills = samplePaintedPixels(painted, [
          [0.12, 0.25],
          [0.5, 0.25],
          [0.88, 0.25],
          [0.12, 0.55],
          [0.5, 0.55],
          [0.88, 0.55],
          [0.12, 0.85],
          [0.5, 0.85],
          [0.88, 0.85],
        ]);
        for (const fill of fills) {
          expect(paintedContrastRatio(linkInk, fill), `${appearance} link`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
        expect(
          contrastRatio(linkInk, paintedChannels("--duet-bubble-chip-fill", undefined, bubble)),
          `${appearance} chip`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    } finally {
      column.remove();
      root.classList.remove("dark");
      applyThemePalette("system", "light");
    }
  },
);
