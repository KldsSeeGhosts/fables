import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { linkedThreadSurface } from "../../linkedThreadSurface";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { LinkedThreadPane } from "./LinkedThreadPane";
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
    expect(getComputedStyle(bodyElement).color).toBe("rgb(27, 42, 46)");
    expect(getComputedStyle(timestampElement).color).toBe("rgb(59, 78, 83)");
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

  // Messages can sit anywhere in the column, so every pixel of its sky must hold the inks.
  for (const [part, element] of [
    ["body", bodyElement],
    ["link", probe.querySelector<HTMLElement>("[data-assistant-link]")!],
    ["timestamp", timestampElement],
    ["PR label", chipLabel],
  ] as const) {
    const ink = cssRgbChannels(getComputedStyle(element).color);
    const ratio = minimumContrastInRegion(backdrop, outer, outer, ink);
    expect(ratio, `${appearance} ${part} anywhere in the column`).toBeGreaterThanOrEqual(4.5);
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

const averageColor = (channels: readonly RgbChannels[]): RgbChannels => {
  const sum = channels.reduce(
    ([red, green, blue], pixel) => [red + pixel[0], green + pixel[1], blue + pixel[2]] as const,
    [0, 0, 0] as RgbChannels,
  );
  return [sum[0] / channels.length, sum[1] / channels.length, sum[2] / channels.length];
};

const maxOf = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);
const minOf = (values: readonly number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);

const WHITE: RgbChannels = [255, 255, 255];

const averageTone = (channels: readonly RgbChannels[]) =>
  contrastRatio(WHITE, averageColor(channels));

function DaylightPanes() {
  return (
    <div className="fixed inset-0 flex">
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
            <span
              data-pane-ink="sidebar footer"
              className="mt-auto px-3 text-sidebar-muted-foreground"
            >
              Settings
            </span>
          </div>
        </div>
      </div>
      <div data-chat-column="" data-chat-hero-layout="" className="min-w-0 flex-1" />
      <div className="w-60 shrink-0">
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
          <span data-pane-ink="details footer" className="mt-auto text-muted-foreground">
            Recaps
          </span>
        </div>
      </div>
    </div>
  );
}

it.each([1440, 1024])(
  "keeps the daylight sidebar and Details one matching sage pair over clouds at %spx",
  async (width) => {
    using _theme = themeSwitch();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(width, 800);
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
    const band = (pane: HTMLElement, from: number, to: number) => {
      const bounds = pane.getBoundingClientRect();
      // Inside the panes' 1px borders, below the selected row and Details' header band.
      return regionPixels(
        painted.get(pane)!,
        bounds,
        new DOMRect(
          bounds.x + 4,
          bounds.y + bounds.height * from,
          bounds.width - 8,
          bounds.height * (to - from),
        ),
      );
    };
    const [sidebarMiddle, detailsMiddle] = [sidebar, details].map((pane) =>
      averageColor(band(pane, 0.3, 0.6)),
    );
    for (const channel of [0, 1, 2]) {
      expect(
        Math.abs(sidebarMiddle![channel]! - detailsMiddle![channel]!),
        `sidebar and Details match (channel ${channel})`,
      ).toBeLessThanOrEqual(6);
    }
    const sidebarTone = contrastRatio(WHITE, sidebarMiddle!);
    const laneTone = averageTone(band(column, 0.3, 0.6));
    expect(sidebarTone, "sidebar is a perceptible tint").toBeGreaterThan(1.3);
    expect(sidebarTone, "sidebar stays a light pane").toBeLessThanOrEqual(1.8);
    expect(sidebarTone, "sidebar sits deeper than the reading lane").toBeGreaterThan(laneTone);
    const [red, green, blue] = sidebarMiddle!;
    expect(green - red, "sidebar is blue-green").toBeGreaterThan(5);
    expect(blue - red, "sidebar is blue-green").toBeGreaterThan(0);

    // The cream cloud banks show through the panes' lower half, warmer than the sky above.
    for (const pane of [sidebar, details]) {
      const warmth = (channels: readonly RgbChannels[]) => -averageBlueShift(channels);
      expect(
        warmth(band(pane, 0.5, 0.99)),
        `${pane === sidebar ? "sidebar" : "Details"} clouds in the lower half`,
      ).toBeGreaterThan(warmth(band(pane, 0.2, 0.29)) + 6);
    }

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
      expect(ratio, `${width}px ${ink.dataset.paneInk}`).toBeGreaterThanOrEqual(4.5);
    }
  },
);

function ContinuousSky({ panels }: { readonly panels: boolean }) {
  return (
    <div className="fixed inset-0 flex">
      {panels ? <div className="w-60 shrink-0" /> : null}
      <div data-chat-column="" className="min-w-0 flex-1">
        <div data-chat-header="" className="h-14">
          <img alt="" hidden />
        </div>
      </div>
      {panels ? <div className="w-80 shrink-0" /> : null}
    </div>
  );
}

async function captureSkyColumn(chatWidth: string | null) {
  const root = document.documentElement;
  if (chatWidth) root.dataset.chatWidth = chatWidth;
  else delete root.dataset.chatWidth;
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  return { bounds: column.getBoundingClientRect(), pixels: await captureElementPixels(column) };
}

// Smooth sampling of the fixed art can shift a channel by a few levels between layouts;
// a veil that moved with the layout shifts whole regions by tens.
function expectSamePaint(
  first: { readonly bounds: DOMRect; readonly pixels: PaintedPixels },
  second: { readonly bounds: DOMRect; readonly pixels: PaintedPixels },
  region: DOMRect,
  label: string,
) {
  const one = regionPixels(first.pixels, first.bounds, region);
  const two = regionPixels(second.pixels, second.bounds, region);
  expect(one.length, label).toBe(two.length);
  let total = 0;
  let shifted = 0;
  for (let index = 0; index < one.length; index += 1) {
    const gap = Math.max(
      ...[0, 1, 2].map((channel) => Math.abs(one[index]![channel]! - two[index]![channel]!)),
    );
    total += gap;
    if (gap > 3) shifted += 1;
  }
  expect(total / one.length, `${label} mean channel gap`).toBeLessThanOrEqual(0.5);
  expect(shifted / one.length, `${label} share of shifted pixels`).toBeLessThanOrEqual(0.001);
}

// Daylight once painted a cream lane sized from the chat width, which read as a separate
// rectangle behind the text. The day sky is now one surface: a window pixel paints the same
// whatever the chat width, whichever side panels are open, and under the header.
it.each([
  [1440, 818],
  [1000, 568],
])("paints the Duet header and chat as one sky at %sx%s", async (width, height) => {
  using _theme = themeSwitch();
  const root = document.documentElement;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  using _shell = {
    [Symbol.dispose]() {
      delete root.dataset.appShell;
      delete root.dataset.chatWidth;
    },
  };
  root.dataset.appShell = "duet";
  root.classList.add("dark");
  applyThemePalette("ksg-salon", "dark");
  const alone = await render(<ContinuousSky panels={false} />);
  const header = document.querySelector<HTMLElement>("[data-chat-header]")!;
  const headerBounds = header.getBoundingClientRect();
  const night = await captureSkyColumn(null);
  header.style.display = "none";
  const nightThread = await captureSkyColumn(null);
  header.style.display = "";
  const nightSampling = getComputedStyle(header).imageRendering;
  const childSampling = getComputedStyle(header.querySelector("img")!).imageRendering;

  root.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");

  const narrow = await captureSkyColumn(null);
  const wide = await captureSkyColumn("wide");
  const full = await captureSkyColumn("full");
  expect(getComputedStyle(header).imageRendering).toBe("pixelated");
  expect(getComputedStyle(header).backgroundImage).toContain("sky-light");
  header.style.display = "none";
  const headless = await captureSkyColumn(null);
  await alone[Symbol.asyncDispose]();
  expectSamePaint(night, nightThread, headerBounds, "night header");
  expect(nightSampling).toBe("pixelated");
  expect(childSampling).toBe("auto");
  await using _panels = await render(<ContinuousSky panels />);
  const paneled = await captureSkyColumn(null);

  const frame = narrow.bounds;
  expectSamePaint(narrow, wide, frame, "wide chat width");
  expectSamePaint(narrow, full, frame, "full chat width");
  expectSamePaint(narrow, headless, headerBounds, "daylight header");
  expectSamePaint(narrow, paneled, paneled.bounds, "side panels open");

  // No column of the window is lifted above the others into a band: across the lower
  // window, where the cloud banks sit, the middle third matches the outer thirds' range.
  const third = narrow.bounds.width / 3;
  const tones = (left: number) =>
    regionPixels(
      narrow.pixels,
      narrow.bounds,
      new DOMRect(left, narrow.bounds.height * 0.5, third, narrow.bounds.height * 0.45),
    ).map((pixel) => contrastRatio(WHITE, pixel));
  const middle = tones(third);
  const sides = [...tones(0), ...tones(2 * third)];
  expect(maxOf(middle), "clouds keep their shadows behind the text").toBeGreaterThan(1.5);
  expect(maxOf(middle)).toBeGreaterThan(maxOf(sides) - 0.15);
});

// The art survives the veil: lit cream peaks and smoky petrol shadows both show in the
// chat column, behind the text as much as beside it.
it("keeps the daylight cloud detail visible across the chat column at 1920px", async () => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1920, 1080);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");
  await using screen = await render(<DaylightPanes />);
  void screen;
  for (const ink of document.querySelectorAll<HTMLElement>("[data-pane-ink]")) {
    ink.style.visibility = "hidden";
  }
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const bounds = column.getBoundingClientRect();
  const painted = await captureElementPixels(column);
  const third = bounds.width / 3;
  for (const [part, left] of [
    ["left", bounds.left],
    ["middle", bounds.left + third],
    ["right", bounds.left + 2 * third],
  ] as const) {
    const tones = regionPixels(
      painted,
      bounds,
      new DOMRect(left, bounds.top + bounds.height * 0.55, third, bounds.height * 0.4),
    ).map((pixel) => contrastRatio(WHITE, pixel));
    expect(minOf(tones), `${part} shows cream peaks`).toBeLessThan(1.3);
    expect(maxOf(tones), `${part} shows petrol shadows`).toBeGreaterThan(1.5);
  }
});

it("keeps the night limb's charcoal palette and sky apart from Daylight's", async () => {
  using _theme = themeSwitch();
  await using screen = await render(<DaylightPanes />);
  void screen;
  const root = document.documentElement;
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const roles = ["--app-theme-canvas", "--app-theme-sidebar", "--app-theme-message-action"];
  const computed = () =>
    roles.map((role) => getComputedStyle(root).getPropertyValue(role).trim().toLowerCase());
  const inline = () => roles.map((role) => root.style.getPropertyValue(role).trim().toLowerCase());

  root.classList.add("dark");
  applyThemePalette("ksg-salon", "dark");
  expect(computed()).toEqual(["#0c0d0f", "#111214", "#8ccaf5"]);
  expect(computed()).not.toEqual(inline());
  expect(getComputedStyle(column).backgroundImage).toContain("sky-dark.webp");

  root.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");
  expect(computed()).toEqual(["#f5f2e8", "#dbe5e1", "#2b6168"]);
  expect(computed()).not.toEqual(inline());
  expect(getComputedStyle(column).backgroundImage).toContain("sky-light");
});

// Fables at night keeps quiet, separated charcoal sidebars over the same pinned planet limb:
// subtle sky continuity crosses both panes while staying calmer than the chat column and readable.
it.each([1440, 1024])(
  "keeps the night sidebar and Details a quiet sky-veiled charcoal pair at %spx",
  async (width) => {
    using _theme = themeSwitch();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(width, 800);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    document.documentElement.classList.add("dark");
    applyThemePalette("ksg-salon", "dark");
    await using screen = await render(<DaylightPanes />);
    void screen;
    const sidebar = document.querySelector<HTMLElement>('[data-slot="sidebar-inner"]')!;
    const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
    const details = document.querySelector<HTMLElement>("[data-thread-details-pane]")!;
    column.removeAttribute("data-chat-hero-layout");
    const inks = [...document.querySelectorAll<HTMLElement>("[data-pane-ink]")];
    for (const ink of inks) ink.style.visibility = "hidden";
    const painted = new Map<HTMLElement, PaintedPixels>();
    for (const pane of [sidebar, column, details]) {
      painted.set(pane, await captureElementPixels(pane));
    }
    for (const ink of inks) ink.style.visibility = "";

    for (const pane of [sidebar, details]) {
      const style = getComputedStyle(pane);
      expect(style.backgroundImage).toContain("sky-dark.webp");
      expect(style.backgroundAttachment.split(",").at(-1)?.trim()).toBe("fixed");
    }

    const band = (pane: HTMLElement, from: number, height: number) => {
      const bounds = pane.getBoundingClientRect();
      return regionPixels(
        painted.get(pane)!,
        bounds,
        new DOMRect(bounds.x + 4, bounds.y + bounds.height * from, bounds.width - 8, height),
      );
    };
    const [sidebarMiddle, detailsMiddle] = [sidebar, details].map((pane) =>
      averageColor(band(pane, 0.3, 240)),
    );
    // Both panes share the same charcoal veil family; Details carries a subtle airglow breath
    // where the pinned limb crosses the right rail, while staying quiet and dark.
    for (const channel of [0, 1, 2]) {
      expect(
        Math.abs(sidebarMiddle![channel]! - detailsMiddle![channel]!),
        `sidebar and Details stay one dark family (channel ${channel})`,
      ).toBeLessThanOrEqual(16);
    }
    for (const [red, green, blue] of [sidebarMiddle!, detailsMiddle!]) {
      expect(Math.max(red, green, blue), "panes stay dark and quiet").toBeLessThan(42);
      expect(
        Math.max(red, green, blue) - Math.min(red, green, blue),
        "panes stay restrained in saturation",
      ).toBeLessThanOrEqual(16);
    }

    // The pinned limb breathes subtly into the sidebars rather than stopping at a flat wall,
    // while the center chat column still reveals more of the sky than either sidebar.
    const maxChroma = (channels: readonly RgbChannels[]) =>
      maxOf(
        channels.map(
          ([red, green, blue]) => Math.max(red, green, blue) - Math.min(red, green, blue),
        ),
      );
    const sidebarPixels = band(sidebar, 0.05, 720);
    const detailsPixels = band(details, 0.05, 720);
    const columnPixels = band(column, 0.05, 720);
    expect(maxChroma(sidebarPixels), "sidebar carries a subtle sky trace").toBeGreaterThan(8);
    expect(maxChroma(detailsPixels), "Details carries a subtle sky trace").toBeGreaterThan(8);
    expect(maxChroma(columnPixels), "chat column stays more open than sidebar").toBeGreaterThan(
      maxChroma(sidebarPixels),
    );
    expect(maxChroma(columnPixels), "chat column stays more open than Details").toBeGreaterThan(
      maxChroma(detailsPixels),
    );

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
      expect(ratio, `${width}px ${ink.dataset.paneInk}`).toBeGreaterThanOrEqual(4.5);
    }
  },
);

// Nyx stays crisp on any display because its pixel sky is scaled to whole pixels per dot.
// The night limb does the same at laptop, desktop, Retina and 4K window sizes.
it.each([
  [1280, 800],
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
])("keeps the night halftone on whole pixels per dot at %ix%i", async (width, height) => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.add("dark");
  applyThemePalette("ksg-salon", "dark");
  await using screen = await render(<AssistantProbe />);
  void screen;
  const style = getComputedStyle(document.querySelector<HTMLElement>("[data-chat-column]")!);
  const sizes = style.backgroundSize.split(",").map((size) => size.trim());
  const [dotWidth, dotHeight] = sizes[1]!.split(" ").map(parseFloat);
  const artWidth = parseFloat(sizes[3]!);
  expect(Number.isInteger(dotWidth), `${width}px dot ${sizes[1]}`).toBe(true);
  expect(dotHeight).toBe(dotWidth);
  expect(artWidth).toBe(dotWidth! * 960);
  expect(artWidth).toBeGreaterThanOrEqual(width);
  expect((artWidth * 9) / 16).toBeGreaterThanOrEqual(height);
  expect(style.imageRendering).toBe("pixelated");
  expect(style.backgroundPosition.split(",").at(-1)!.trim()).toBe("100% 100%");
});

// Daylight shares the night halftone's grid: whole pixels per dot, centred on a whole pixel
// so its gaps land between dots and its cloud banks stay balanced.
it.each([
  [1280, 800],
  [1920, 1080],
  [2560, 1440],
])("keeps the daylight halftone on whole pixels per dot at %ix%i", async (width, height) => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.remove("dark");
  applyThemePalette("ksg-salon", "light");
  await using screen = await render(<AssistantProbe />);
  void screen;
  const style = getComputedStyle(document.querySelector<HTMLElement>("[data-chat-column]")!);
  const sizes = style.backgroundSize.split(",").map((size) => size.trim());
  const [dotWidth, dotHeight] = sizes[1]!.split(" ").map(parseFloat);
  const artWidth = parseFloat(sizes[3]!);
  expect(style.backgroundImage).toContain("sky-light.webp");
  expect(Number.isInteger(dotWidth), `${width}px dot ${sizes[1]}`).toBe(true);
  expect(dotHeight).toBe(dotWidth);
  expect(artWidth).toBe(dotWidth! * 960);
  expect(style.imageRendering).toBe("pixelated");
  const positions = style.backgroundPosition.split(",").map((position) => position.trim());
  const left = parseFloat(positions.at(-1)!);
  expect(Number.isInteger(left)).toBe(true);
  expect(Math.abs(left - (width - artWidth) / 2)).toBeLessThanOrEqual(1);
  expect(new Set(positions.slice(1)).size).toBe(1);
});

it("paints one continuous night sky across the column with the limb in view", async () => {
  using _theme = themeSwitch();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1920, 1080);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  document.documentElement.classList.add("dark");
  applyThemePalette("ksg-salon", "dark");
  await using screen = await render(<DaylightPanes />);
  void screen;
  for (const ink of document.querySelectorAll<HTMLElement>("[data-pane-ink]")) {
    ink.style.visibility = "hidden";
  }
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const bounds = column.getBoundingClientRect();
  const third = bounds.width / 3;
  const strip = (painted: PaintedPixels, index: number, top: number, height: number) =>
    regionPixels(
      painted,
      bounds,
      new DOMRect(bounds.left + third * index, bounds.top + top, third, height),
    );

  // A new chat opens onto the limb at full strength beside the hero.
  const hero = await captureElementPixels(column);
  const right = strip(hero, 2, 0, bounds.height);
  const cobalt = right.filter(([red, green, blue]) => blue - red > 90 && blue > green);
  const ember = right.filter(([red, , blue]) => red - blue > 90);
  expect(cobalt.length / right.length, "hero shows cobalt airglow").toBeGreaterThan(0.015);
  expect(ember.length, "hero shows the ember on the limb").toBeGreaterThan(50);

  // A thread keeps one even veil: no lane or band at the text width, and the limb shows.
  column.removeAttribute("data-chat-hero-layout");
  const thread = await captureElementPixels(column);
  const low = bounds.height * 0.8;
  const [left, middle] = [0, 1].map((index) =>
    averageTone(strip(thread, index, low, bounds.height * 0.15)),
  );
  expect(Math.abs(left! - middle!), "the lane is not a separate band").toBeLessThan(1.5);
  const trace = strip(thread, 2, 0, bounds.height).filter(
    ([red, , blue]) => blue - red > 20 || red - blue > 20,
  );
  expect(trace.length, "the limb shows through the thread veil").toBeGreaterThan(500);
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
      expect(style.getPropertyValue("--fables-veil-day").trim()).toBe("97%");
    });
    await expectAssistantReadability("light");
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }
});

it("pins the linked read-only Solo drawer to the same sky as the chat in both appearances", async () => {
  using _theme = themeSwitch();
  const root = document.documentElement;
  const previous = root.dataset.appShell;
  root.dataset.appShell = "duet";
  const environmentId = EnvironmentId.make("studio");
  try {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <div data-chat-column="" />
        <LinkedThreadPane
          panelRef={{ environmentId, threadId: ThreadId.make("captain:mado:0") }}
          surface={linkedThreadSurface({
            viaEnvironmentId: environmentId,
            environmentId: EnvironmentId.make("remote"),
            threadId: ThreadId.make("solo"),
            label: "KidsSeeGhosts",
            title: "First playable morning",
          })}
          visible={false}
          onClose={() => {}}
          onBackToSubagents={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "Connect to interact" })).toBeVisible();
    const drawer = screen.container.querySelector("[data-chat-canvas]")!;
    const column = screen.container.querySelector("[data-chat-column]")!;
    for (const appearance of ["dark", "light"] as const) {
      root.classList.toggle("dark", appearance === "dark");
      applyThemePalette("ksg-salon", appearance);
      const style = getComputedStyle(drawer);
      expect(style.backgroundImage).toContain(`sky-${appearance}`);
      expect(style.background).toBe(getComputedStyle(column).background);
    }
  } finally {
    if (previous === undefined) delete root.dataset.appShell;
    else root.dataset.appShell = previous;
  }
});
