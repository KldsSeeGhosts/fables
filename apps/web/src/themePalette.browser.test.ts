import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";

import "~/index.css";
import {
  captureElementPixels,
  contrastRatio as paintedContrastRatio,
  cssRgbChannels,
  samplePaintedPixels,
} from "../test/paintedContrast";
import { compositeInk, contrastRatio, cssColorChannels } from "../test/contrast";
import { applyThemePalette, getStandardPaintedThemeColors } from "./themePalette";

function paintedChannels(
  variable: string,
  canvas: readonly number[] = [0, 0, 0],
  parent: HTMLElement = document.body,
): number[] {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${variable})`;
  parent.append(probe);
  try {
    const color = cssColorChannels(getComputedStyle(probe).backgroundColor);
    return color.rgb.map(
      (channel, index) => channel * color.alpha + canvas[index]! * (1 - color.alpha),
    );
  } finally {
    probe.remove();
  }
}

type RgbChannels = readonly number[];

async function screenshotImage(element: Element): Promise<ImageData> {
  const base64 = await page.screenshot({ element, save: false });
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Small sky stars and the dithered grain are texture, not the field behind a whole glyph. Average
 * one cell before taking the worst contrast so a one-pixel bright dot does not decide the result.
 */
function averagedColumnCells(image: ImageData, columnIndex: number): RgbChannels[] {
  const cellSize = Math.max(4, Math.round(image.width / 40));
  const margin = Math.max(2, Math.floor(cellSize / 2));
  const columnWidth = image.width / 3;
  const columnStart = Math.floor(columnWidth * columnIndex) + margin;
  const columnEnd = Math.ceil(columnWidth * (columnIndex + 1)) - margin;
  const cells: RgbChannels[] = [];
  for (let y = margin; y < image.height - margin; y += cellSize) {
    for (let x = columnStart; x < columnEnd; x += cellSize) {
      const xEnd = Math.min(x + cellSize, columnEnd);
      const yEnd = Math.min(y + cellSize, image.height - margin);
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let py = y; py < yEnd; py += 1) {
        for (let px = x; px < xEnd; px += 1) {
          const offset = (py * image.width + px) * 4;
          red += image.data[offset]!;
          green += image.data[offset + 1]!;
          blue += image.data[offset + 2]!;
          count += 1;
        }
      }
      if (count > 0) cells.push([red / count, green / count, blue / count]);
    }
  }
  return cells;
}

function minimumContrast(color: string, surfaces: readonly RgbChannels[]): number {
  let minimum = Number.POSITIVE_INFINITY;
  for (const surface of surfaces) {
    minimum = Math.min(minimum, contrastRatio(compositeInk(color, surface), surface));
  }
  return minimum;
}

function duetSidebarContrastFixture() {
  const frame = document.createElement("div");
  frame.dataset.appSidebar = "";
  frame.dataset.chromeScope = "";
  frame.style.width = "300px";
  frame.style.height = "640px";
  frame.style.overflow = "hidden";
  const inner = document.createElement("div");
  inner.dataset.slot = "sidebar-inner";
  inner.className = "bg-sidebar surface-grain";
  inner.style.height = "100%";
  const drop = document.createElement("div");
  drop.dataset.duetSidebarSkyHost = "";
  drop.className = "relative isolate flex min-h-0 flex-1 flex-col";
  drop.style.height = "100%";
  const sky = document.createElement("span");
  sky.dataset.duetSidebarSky = "";
  sky.className = "pointer-events-none absolute inset-0 -z-10 overflow-hidden";
  const columns = document.createElement("div");
  columns.style.position = "absolute";
  columns.style.inset = "0";
  columns.style.display = "grid";
  columns.style.gridTemplateColumns = "repeat(3, 1fr)";
  const transparent = document.createElement("div");
  const hover = document.createElement("div");
  hover.style.background = "var(--sidebar-row-hover)";
  const selected = document.createElement("div");
  selected.style.background = "var(--duet-row-active)";
  columns.append(transparent, hover, selected);

  const probeHost = document.createElement("div");
  probeHost.style.height = "0";
  probeHost.style.overflow = "hidden";
  const probe = (name: string, className: string, live?: string): HTMLElement => {
    const element = document.createElement("span");
    element.dataset.contrastProbe = name;
    element.className = className;
    if (live !== undefined) element.dataset.duetLive = live;
    element.textContent = name;
    probeHost.append(element);
    return element;
  };
  const probes = {
    working: probe("working", "text-meta text-(--duet-working-text)", "working"),
    shineWorking: probe(
      "shine working",
      "text-meta text-(--duet-working-text) working-status-shine",
    ),
    needsInput: probe("needs-input", "text-meta text-(--duet-needs-input-text)", "needs-input"),
    done: probe("done", "text-meta text-(--duet-ready-text)", "done"),
    failed: probe("failed", "text-meta text-(--duet-failed-text)", "failed"),
    timestamp: probe("timestamp", "text-meta text-muted-foreground tabular-nums"),
    dimTimestamp: probe("dim timestamp", "text-meta text-dim-foreground tabular-nums"),
    placeholderTimestamp: probe("placeholder timestamp", "text-meta text-placeholder tabular-nums"),
    detail: probe("detail", "text-control text-foreground/75"),
    settledTitle: probe("settled title", "text-control text-secondary-label"),
    settledMeta: probe("settled meta", "text-meta text-(--sidebar-settled-meta)"),
    settledSection: probe("settled section", "text-meta text-(--sidebar-settled-label)"),
    shelfSection: probe("shelf section", "text-meta text-(--sidebar-shelf-foreground)"),
    activeGroup: probe("active group", "text-label text-thread-group"),
    infoStatus: probe("info status", "text-micro text-info-foreground"),
    warningStatus: probe("warning status", "text-micro text-warning-foreground"),
  };

  drop.append(sky, columns, probeHost);
  inner.append(drop);
  frame.append(inner);
  return { frame, probes };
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
          const expected = cssColorChannels(colors[role]).rgb;
          const painted = paintedChannels(variable, canvas);
          expected.forEach((channel, index) => {
            expect(Math.abs(channel - painted[index]!), `${appearance} ${role}`).toBeLessThan(1.5);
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
        const linkInk = cssRgbChannels(getComputedStyle(link).color);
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

it.each(["ksg-salon", "t3-code-classic"] as const)(
  "keeps Duet sidebar status text readable over the sky in %s",
  async (theme) => {
    const root = document.documentElement;
    const previousShell = root.dataset.appShell;
    root.dataset.appShell = "duet";
    const { frame, probes } = duetSidebarContrastFixture();
    document.body.append(frame);
    try {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        applyThemePalette(theme, appearance);
        const image = await screenshotImage(frame);
        const columns = [0, 1, 2].map((column) => averagedColumnCells(image, column));
        const styles = Object.fromEntries(
          Object.entries(probes).map(([name, element]) => [name, getComputedStyle(element)]),
        ) as Record<keyof typeof probes, CSSStyleDeclaration>;
        const measurements = Object.fromEntries(
          ["default", "hover", "selected"].map((state, column) => [
            state,
            Object.fromEntries(
              Object.entries(styles).map(([name, style]) => [
                name,
                minimumContrast(style.color, columns[column]!),
              ]),
            ),
          ]),
        );
        for (const [state, ratios] of Object.entries(measurements)) {
          for (const [name, ratio] of Object.entries(ratios)) {
            expect
              .soft(ratio, `${theme} ${appearance} ${state} ${name}: ${ratio.toFixed(2)}`)
              .toBeGreaterThanOrEqual(4.5);
          }
        }
        for (const name of ["working", "shineWorking"] as const) {
          expect(
            Number(styles[name].fontWeight),
            `${theme} ${appearance} ${name} weight`,
          ).toBeGreaterThan(Number(styles.timestamp.fontWeight));
        }
      }
    } finally {
      frame.remove();
      root.classList.remove("dark");
      if (previousShell === undefined) delete root.dataset.appShell;
      else root.dataset.appShell = previousShell;
      applyThemePalette("system", "light");
    }
  },
);
