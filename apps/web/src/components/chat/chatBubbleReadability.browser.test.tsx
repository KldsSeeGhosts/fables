import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import {
  captureElementPixels,
  compositeChannels,
  contrastRatio,
  cssChannels,
  cssRgbChannels,
  samplePaintedPixels,
  type PaintedPixels,
  type RgbChannels,
  type RgbaChannels,
} from "../../../test/paintedContrast";
import { render } from "../../../test/render";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

function themeSwitch(): Disposable {
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("dark");
      applyThemePalette("system", "light");
    },
  };
}

function Bubble() {
  return (
    <div className="surface-bubble duet-user-bubble" data-user-message-bubble="">
      <div className="chat-markdown">
        <p>
          <span data-bubble-body>Body copy.</span> Review PR{" "}
          <ContextChip kind="pr-open">
            <PullRequestGlyph.pullRequest />
            <ContextChipLabel>#123</ContextChipLabel>
          </ContextChip>{" "}
          with <a href="https://example.com">a link</a> and <code>inline code</code>.
        </p>
        <blockquote>Quoted guidance stays readable.</blockquote>
      </div>
    </div>
  );
}

function ChatFixture({ children }: { readonly children: ReactNode }) {
  return (
    <div data-chat-column="" className="min-h-[520px]">
      <div className="messages-timeline-scroll h-full">
        <div data-chat-bubbles="">
          <style>{"* { transition: none !important; }"}</style>
          <div className="chat-content-lane py-6">{children}</div>
        </div>
      </div>
    </div>
  );
}

function fillSamplesOf(bubble: HTMLElement, fills: readonly RgbChannels[]) {
  const chip = bubble.querySelector<HTMLElement>('[data-slot="context-chip"]')!;
  const label = chip.querySelector<HTMLElement>('[data-slot="context-chip-label"]')!;
  const icon = chip.querySelector("svg")!;
  const code = bubble.querySelector<HTMLElement>("code")!;
  const entries = [
    ["body", bubble.querySelector<HTMLElement>("[data-bubble-body]")!, undefined],
    ["PR label", label, chip],
    ["PR icon", icon, chip],
    ["link", bubble.querySelector<HTMLElement>("a")!, undefined],
    ["code", code, code],
    ["quote", bubble.querySelector<HTMLElement>("blockquote")!, undefined],
  ] as const;
  return entries.map(([part, element, surfaceElement]) => {
    const ink = cssRgbChannels(getComputedStyle(element).color);
    const overlay = surfaceElement
      ? cssChannels(getComputedStyle(surfaceElement).backgroundColor)
      : undefined;
    const ratios = fills.map((fill) =>
      contrastRatio(ink, overlay ? compositeChannels(overlay, fill) : fill),
    );
    return [part, Math.min(...ratios)] as const;
  });
}

// Salon's rust user bubble once drew PR references in their green state tone.
it.each(["system", ...BUILT_IN_THEME_IDS])(
  "keeps body text, PR references, links and code readable on the user bubble in %s",
  async (theme) => {
    using _theme = themeSwitch();
    await using screen = await render(
      <ChatFixture>
        <Bubble />
        <div
          aria-hidden
          data-bubble-swatch
          className="surface-bubble duet-user-bubble mt-4 h-21 w-80"
        />
      </ChatFixture>,
    );
    void screen;
    const bubble = document.querySelector<HTMLElement>(".duet-user-bubble")!;
    const swatch = document.querySelector<HTMLElement>("[data-bubble-swatch]")!;
    for (const appearance of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", appearance === "dark");
      applyThemePalette(theme, appearance);
      const painted = await captureElementPixels(swatch);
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
      const where = `${theme} ${appearance}`;
      for (const [part, ratio] of fillSamplesOf(bubble, fills)) {
        expect(ratio, `${where} ${part}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);

function AssistantProbe() {
  return (
    <ChatFixture>
      <div data-assistant-probe="" className="duet-assistant-prose invisible">
        <div className="chat-markdown">
          <p>
            <span data-assistant-body>Agent body copy</span> with{" "}
            <a data-assistant-link href="https://example.com">
              a link
            </a>
            , <code data-assistant-code>inline code</code>
            <code
              aria-hidden
              data-assistant-code-swatch=""
              className="inline-block h-5 w-16"
            /> and{" "}
            <ContextChip kind="pr-open">
              <PullRequestGlyph.pullRequest />
              <ContextChipLabel>#123</ContextChipLabel>
            </ContextChip>
            .
          </p>
          <blockquote data-assistant-quote>Quoted guidance stays readable.</blockquote>
        </div>
        <div className="mt-1 flex items-center gap-2">
          <p
            data-assistant-timestamp
            className="font-medium text-xs text-(--chat-muted-foreground) tabular-nums"
          >
            10:42 PM
          </p>
        </div>
      </div>
    </ChatFixture>
  );
}

function minimumContrastInRegion(
  pixels: PaintedPixels,
  outer: DOMRect,
  region: DOMRect,
  ink: RgbChannels,
  overlay?: RgbaChannels,
): number {
  const scaleX = pixels.width / outer.width;
  const scaleY = pixels.height / outer.height;
  const left = Math.max(0, Math.floor((region.left - outer.left) * scaleX));
  const top = Math.max(0, Math.floor((region.top - outer.top) * scaleY));
  const right = Math.min(pixels.width, Math.ceil((region.right - outer.left) * scaleX));
  const bottom = Math.min(pixels.height, Math.ceil((region.bottom - outer.top) * scaleY));
  const ratios = new Map<number, number>();
  let count = 0;
  let minimum = Infinity;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const offset = (y * pixels.width + x) * 4;
      const red = pixels.data[offset]!;
      const green = pixels.data[offset + 1]!;
      const blue = pixels.data[offset + 2]!;
      const key = (red << 16) | (green << 8) | blue;
      let ratio = ratios.get(key);
      if (ratio === undefined) {
        const backdrop = [red, green, blue] as const;
        ratio = contrastRatio(ink, overlay ? compositeChannels(overlay, backdrop) : backdrop);
        ratios.set(key, ratio);
      }
      minimum = Math.min(minimum, ratio);
      count += 1;
    }
  }
  if (count === 0) throw new Error("Contrast region had no painted pixels");
  return minimum;
}

async function expectAssistantReadability(appearance: "light" | "dark") {
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const probe = document.querySelector<HTMLElement>("[data-assistant-probe]")!;
  expect(getComputedStyle(column).backgroundImage).toContain("linear-gradient");
  const backdrop = await captureElementPixels(column);
  probe.style.visibility = "visible";
  const outer = column.getBoundingClientRect();
  const bodyElement = probe.querySelector<HTMLElement>("[data-assistant-body]")!;
  const timestampElement = probe.querySelector<HTMLElement>("[data-assistant-timestamp]")!;
  if (appearance === "light") {
    expect(getComputedStyle(bodyElement).color).toBe("rgb(29, 34, 59)");
    expect(getComputedStyle(timestampElement).color).toBe("rgb(70, 80, 108)");
  }
  const chip = probe.querySelector<HTMLElement>('[data-slot="context-chip"]')!;
  const chipLabel = chip.querySelector<HTMLElement>('[data-slot="context-chip-label"]')!;
  const chipIcon = chip.querySelector("svg")!;
  const entries = [
    ["body", bodyElement, undefined],
    ["link", probe.querySelector<HTMLElement>("[data-assistant-link]")!, undefined],
    ["timestamp", probe.querySelector<HTMLElement>("[data-assistant-timestamp]")!, undefined],
    ["PR label", chipLabel, chip],
    ["PR icon", chipIcon, chip],
    ["quote", probe.querySelector<HTMLElement>("[data-assistant-quote]")!, undefined],
  ] as const;
  for (const [part, element, surfaceElement] of entries) {
    const ink = cssRgbChannels(getComputedStyle(element).color);
    const overlay = surfaceElement
      ? cssChannels(getComputedStyle(surfaceElement).backgroundColor)
      : undefined;
    const ratio = minimumContrastInRegion(
      backdrop,
      outer,
      element.getBoundingClientRect(),
      ink,
      overlay,
    );
    expect(ratio, `${appearance} ${part}`).toBeGreaterThanOrEqual(4.5);
  }

  const code = probe.querySelector<HTMLElement>("[data-assistant-code]")!;
  const codeSwatch = probe.querySelector<HTMLElement>("[data-assistant-code-swatch]")!;
  const codeInk = cssRgbChannels(getComputedStyle(code).color);
  const codePaint = await captureElementPixels(codeSwatch);
  const codeRatios = samplePaintedPixels(codePaint, [
    [0.2, 0.25],
    [0.5, 0.5],
    [0.8, 0.75],
  ]).map((surface) => contrastRatio(codeInk, surface));
  expect(Math.min(...codeRatios), `${appearance} inline code`).toBeGreaterThanOrEqual(4.5);

  // Text stays in the reading lane; past it the daylight veil thins toward the sun.
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const laneHalf =
    (parseFloat(getComputedStyle(column).getPropertyValue("--chat-content-max-width")) * rem) / 2 +
    2 * rem;
  const laneLeft = Math.max(outer.left, outer.left + outer.width / 2 - laneHalf);
  const laneRight = Math.min(outer.right, outer.left + outer.width / 2 + laneHalf);
  const lane = new DOMRect(laneLeft, outer.top, laneRight - laneLeft, outer.height);
  for (const [part, element] of [
    ["body", bodyElement],
    ["link", probe.querySelector<HTMLElement>("[data-assistant-link]")!],
    ["timestamp", timestampElement],
    ["PR label", chipLabel],
  ] as const) {
    const ink = cssRgbChannels(getComputedStyle(element).color);
    const ratio = minimumContrastInRegion(backdrop, outer, lane, ink);
    expect(ratio, `${appearance} ${part} at sky extreme`).toBeGreaterThanOrEqual(4.5);
  }
}

it.each(["light", "dark"] as const)(
  "keeps unboxed assistant prose readable over the Fables sky in %s",
  async (appearance) => {
    using _theme = themeSwitch();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 800);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    document.documentElement.classList.toggle("dark", appearance === "dark");
    applyThemePalette("ksg-salon", appearance);
    await using screen = await render(<AssistantProbe />);
    void screen;
    await expectAssistantReadability(appearance);
  },
);

it("keeps daylight assistant prose readable at a mobile pane width", async () => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");
  await using screen = await render(<AssistantProbe />);
  void screen;
  await expectAssistantReadability("light");
});

function regionPixels(pixels: PaintedPixels, outer: DOMRect, region: DOMRect): RgbChannels[] {
  const scaleX = pixels.width / outer.width;
  const scaleY = pixels.height / outer.height;
  const left = Math.max(0, Math.floor((region.left - outer.left) * scaleX));
  const top = Math.max(0, Math.floor((region.top - outer.top) * scaleY));
  const right = Math.min(pixels.width, Math.ceil((region.right - outer.left) * scaleX));
  const bottom = Math.min(pixels.height, Math.ceil((region.bottom - outer.top) * scaleY));
  const channels: RgbChannels[] = [];
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const offset = (y * pixels.width + x) * 4;
      channels.push([pixels.data[offset]!, pixels.data[offset + 1]!, pixels.data[offset + 2]!]);
    }
  }
  return channels;
}

const averageBlueShift = (channels: readonly RgbChannels[]) =>
  channels.reduce((sum, [red, , blue]) => sum + blue - red, 0) / channels.length;

const WHITE: RgbChannels = [255, 255, 255];

const deepestTone = (channels: readonly RgbChannels[]) =>
  channels.reduce((deepest, pixel) => Math.max(deepest, contrastRatio(WHITE, pixel)), 1);

// Daylight once let the full sky and its clouds through behind text; Nyx keeps it a trace.
it.each([1280, 900, 390])(
  "keeps the daylight reading lane near-white with the sky as a trace at %spx",
  async (width) => {
    using _theme = themeSwitch();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(width, 800);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    document.documentElement.classList.remove("dark");
    applyThemePalette("ksg-salon", "light");
    await using screen = await render(<AssistantProbe />);
    void screen;
    const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
    const outer = column.getBoundingClientRect();
    const painted = await captureElementPixels(column);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const laneHalf =
      (parseFloat(getComputedStyle(column).getPropertyValue("--chat-content-max-width")) * rem) /
        2 +
      2 * rem;
    const laneLeft = Math.max(outer.left, outer.left + outer.width / 2 - laneHalf);
    const laneRight = Math.min(outer.right, outer.left + outer.width / 2 + laneHalf);
    const lane = regionPixels(
      painted,
      outer,
      new DOMRect(laneLeft, outer.top, laneRight - laneLeft, outer.height),
    );
    expect(deepestTone(lane), `${width}px lane stays near-white`).toBeLessThanOrEqual(1.15);
    // Paper alone is 4 bluer than red; the sky under it still tints the column.
    expect(averageBlueShift(lane), `${width}px sky trace`).toBeGreaterThan(5);
    if (laneRight - laneLeft < outer.width - 4 * rem) {
      const gutters = [outer.left, outer.right - 2 * rem].flatMap((left) =>
        regionPixels(painted, outer, new DOMRect(left, outer.top, 2 * rem, outer.height)),
      );
      expect(averageBlueShift(gutters), `${width}px gutters`).toBeGreaterThan(
        averageBlueShift(lane) + 8,
      );
    }
  },
);

function DaylightPanes() {
  return (
    <div className="flex h-[640px]">
      <div data-app-sidebar="" className="flex w-60 shrink-0 flex-col">
        <div data-slot="sidebar-inner" className="flex h-full flex-col">
          <div data-duet-sidebar-sky-host="" className="relative isolate flex flex-1 flex-col p-2">
            <span data-duet-sidebar-sky="" className="absolute inset-0 -z-10" />
            <div data-thread-item="">
              <div aria-current="page" className="rounded-lg bg-(--duet-row-active) px-3 py-2">
                <span data-pane-ink="sidebar title" className="text-sidebar-foreground">
                  Ye
                </span>
              </div>
            </div>
            <span data-pane-ink="sidebar meta" className="px-3 text-sidebar-muted-foreground">
              34m
            </span>
          </div>
        </div>
      </div>
      <div data-chat-column="" data-chat-hero-layout="" className="min-w-0 flex-1" />
      <div className="w-80 shrink-0">
        <div data-thread-details-pane="details" className="flex h-full flex-col gap-2 p-3">
          <span data-pane-ink="details label" className="text-muted-foreground">
            Library
          </span>
          <div data-details-group-probe="" className="rounded-2xl bg-(--details-group-fill) p-2">
            <span data-pane-ink="group text">Instructions</span>{" "}
            <span data-pane-ink="group meta" className="text-muted-foreground">
              AGENTS.md
            </span>{" "}
            <span data-pane-ink="group link" className="text-(--duet-link)">
              NOTES.md
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

it("keeps the daylight sidebar, canvas and Details one readable family", async () => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");
  await using screen = await render(<DaylightPanes />);
  void screen;
  const sidebar = document.querySelector<HTMLElement>('[data-slot="sidebar-inner"]')!;
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const details = document.querySelector<HTMLElement>("[data-thread-details-pane]")!;
  const inks = [...document.querySelectorAll<HTMLElement>("[data-pane-ink]")];
  for (const ink of inks) ink.style.visibility = "hidden";
  const painted = new Map<HTMLElement, PaintedPixels>();
  for (const pane of [sidebar, column, details]) {
    painted.set(pane, await captureElementPixels(pane));
  }
  for (const ink of inks) ink.style.visibility = "";

  // A new chat keeps the thread's paper by day instead of the open sky.
  expect(getComputedStyle(column).backgroundImage).not.toContain("radial-gradient");
  const tones = [sidebar, column, details].map((pane) => {
    const pixels = painted.get(pane)!;
    const bounds = pane.getBoundingClientRect();
    // The empty lower half, inside the panes' 1px borders.
    const empty = new DOMRect(
      bounds.x + 4,
      bounds.y + bounds.height / 2,
      bounds.width - 8,
      bounds.height / 2 - 4,
    );
    return deepestTone(regionPixels(pixels, bounds, empty));
  });
  const [sidebarTone, , detailsTone] = tones;
  expect(sidebarTone, "sidebar stays a pale tint").toBeLessThanOrEqual(1.35);
  expect(sidebarTone, "sidebar is tinted against the canvas").toBeGreaterThan(1.15);
  expect(detailsTone, "Details stays close to the canvas").toBeLessThanOrEqual(1.15);

  for (const ink of inks) {
    const pane = ink.closest<HTMLElement>(
      '[data-slot="sidebar-inner"], [data-thread-details-pane]',
    )!;
    const surface = ink.closest<HTMLElement>('[aria-current="page"], [data-details-group-probe]');
    const overlay = surface ? cssChannels(getComputedStyle(surface).backgroundColor) : undefined;
    const ratio = minimumContrastInRegion(
      painted.get(pane)!,
      pane.getBoundingClientRect(),
      ink.getBoundingClientRect(),
      cssRgbChannels(getComputedStyle(ink).color),
      overlay,
    );
    expect(ratio, ink.dataset.paneInk).toBeGreaterThanOrEqual(4.5);
  }
});

it("keeps daylight text readable with reduced transparency and high contrast", async () => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");
  await using screen = await render(<AssistantProbe />);
  void screen;
  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-transparency", value: "reduce" },
      { name: "prefers-contrast", value: "more" },
    ],
  });
  try {
    await vi.waitFor(() => {
      const style = getComputedStyle(document.documentElement);
      expect(style.getPropertyValue("--fables-veil-thread-center").trim()).toBe("98%");
    });
    await expectAssistantReadability("light");
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }
});
