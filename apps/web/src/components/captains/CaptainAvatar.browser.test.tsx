import { CaptainAvatar } from "./CaptainAvatar";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const part = (root: ParentNode, name: string) =>
  root.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
const motion = (element: Element) => getComputedStyle(element).animationName;

it("draws the emblem's matte body, white wave and pet without a face or a highlight", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "drop", color: "purple" }} size="hero" state="working" />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;

  expect(avatar.getAttribute("data-captain-state")).toBe("working");
  expect(avatar.getAttribute("data-duet-palette")).toBe("plum");
  expect(avatar.getAttribute("data-captain-tier")).toBe("lg");
  expect(
    avatar.querySelector("[data-captain-creature]")?.getAttribute("data-captain-creature"),
  ).toBe("heart-wave");
  const stops = [...avatar.querySelectorAll("[data-captain-creature-body] radialGradient stop")];
  expect(stops.map((stop) => stop.getAttribute("stop-color"))).toEqual([
    "#9068b9",
    "#7e4fae",
    "#653f8b",
  ]);
  expect(part(avatar, "wave").tagName).toBe("SPAN");
  expect(part(avatar, "wave").querySelector("path")?.getAttribute("stroke")).toBe(
    "var(--creature-white)",
  );
  for (const name of ["perch", "orbit-front", "orbit-back"]) {
    expect(part(avatar, name)).not.toBeNull();
  }
  expect(avatar.querySelector("[data-captain-mascot-eyes]")).toBeNull();
  expect(avatar.querySelector("animate")).toBeNull();
});

it("draws sidebar sizes in the small tier without rim or contact shadow", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} size="sidebar" />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;

  expect(avatar.getAttribute("data-captain-tier")).toBe("sm");
  expect(avatar.querySelector('[data-part="ground"]')).toBeNull();
  expect(avatar.querySelectorAll("[data-captain-creature-body] path")).toHaveLength(1);
  expect(getComputedStyle(avatar).backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

it("orbits the pet and rolls the wave while working, moving only by transform and opacity", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} state="working" />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;
  const reduced = reducedMotion();
  const strip = part(avatar, "strip");
  const front = part(avatar, "orbit-front");

  expect(motion(strip)).toBe(reduced ? "none" : "captain-creature-roll");
  expect(motion(front)).toBe(reduced ? "none" : "captain-creature-orbit-front");
  expect(motion(part(avatar, "orbit-back"))).toBe(reduced ? "none" : "captain-creature-orbit-back");
  expect(motion(part(avatar, "body"))).toBe("none");
  if (!reduced) {
    expect(getComputedStyle(strip).animationDuration).toBe("3.2s");
    expect(getComputedStyle(front).animationDuration).toBe("4.8s");
  }
  const animated = [...avatar.querySelectorAll("*")].filter(
    (element) => getComputedStyle(element).animationIterationCount === "infinite",
  );
  if (!reduced) expect(animated.length).toBeLessThanOrEqual(5);

  const keyframes = [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter(
      (rule): rule is CSSKeyframesRule =>
        rule instanceof CSSKeyframesRule &&
        (rule.name.startsWith("captain-creature-") || rule.name.startsWith("captain-avatar-")),
    );
  expect(keyframes.length).toBeGreaterThan(0);
  for (const rule of keyframes) {
    for (const frame of rule.cssRules) {
      const style = (frame as CSSKeyframeRule).style;
      for (const property of style) expect(["transform", "opacity"]).toContain(property);
    }
  }
});

it("pauses working motion outside the scroll viewport or in a hidden document", async () => {
  await using screen = await render(
    <div data-testid="avatar-viewport" style={{ height: 40, overflow: "auto" }}>
      <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} state="working" />
      <div style={{ height: 100 }} />
    </div>,
  );
  if (reducedMotion()) return;
  using visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));

  const viewport = screen.getByTestId("avatar-viewport").element();
  const avatar = viewport.querySelector<HTMLElement>("[data-captain-avatar]")!;
  Object.assign(avatar.style, {
    display: "block",
    position: "relative",
    width: "24px",
    height: "24px",
  });
  const layer = part(avatar, "orbit-front");
  const playState = () => getComputedStyle(layer).animationPlayState;
  viewport.scrollTop = 0;
  await vi.waitFor(() => expect(playState()).toBe("running"));

  viewport.scrollTop = 100;
  await vi.waitFor(() => expect(playState()).toBe("paused"));
  expect(getComputedStyle(layer).willChange).toBe("auto");

  viewport.scrollTop = 0;
  await vi.waitFor(() => expect(playState()).toBe("running"));

  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(playState()).toBe("paused");

  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(playState()).toBe("running");
});

it.each([
  ["waiting", "perch-needs", "captain-creature-call"],
  ["failed", "fallen", "captain-creature-fall"],
  ["offline", "perch-offline", null],
] as const)("holds the %s pet after one call", async (state, pet, name) => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} size="hero" state={state} />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;
  const layer = part(avatar, pet);

  expect(getComputedStyle(part(avatar, "perch")).opacity).toBe("0");
  if (reducedMotion() || name === null) {
    expect(getComputedStyle(layer).opacity).toBe("1");
    return;
  }
  expect(motion(layer)).toBe(name);
  expect(getComputedStyle(layer).animationIterationCount).toBe("1");
});

it("greys an offline creature and flattens its wave, unlike an archived one", async () => {
  await using screen = await render(
    <>
      <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} size="hero" state="offline" />
      <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} size="hero" state="archived" />
    </>,
  );
  const [offline, archived] =
    screen.container.querySelectorAll<HTMLElement>("[data-captain-avatar]");

  expect(getComputedStyle(part(offline!, "rig")).filter).toBe("grayscale(1)");
  expect(getComputedStyle(part(offline!, "wave")).transform).not.toBe("none");
  expect(getComputedStyle(part(archived!, "wave")).transform).toBe("none");
  expect(part(archived!, "perch-offline")).toBeNull();
});

it("plays Done once while celebrate is set", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} state="idle" celebrate />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;

  expect(avatar.getAttribute("data-captain-pose")).toBe("done");
  if (reducedMotion()) {
    expect(getComputedStyle(part(avatar, "perch-done")).opacity).toBe("1");
    return;
  }
  expect(motion(part(avatar, "perch-done"))).toBe("captain-creature-done-pet");
  expect(motion(part(avatar, "rig"))).toBe("captain-creature-celebrate");
});

it("draws the light sea inside black chrome on a light page", async () => {
  await using screen = await render(
    <div className="black-chrome">
      <CaptainAvatar avatar={{ preset: "pentagon", color: "red" }} />
      <div data-chrome-scope="">
        <CaptainAvatar avatar={{ preset: "pentagon", color: "red" }} />
      </div>
    </div>,
  );
  const [lightSea, darkSea] =
    screen.container.querySelectorAll<SVGPathElement>('[data-part="sea"] path');
  expect(getComputedStyle(lightSea!).stroke).toBe("rgb(20, 20, 19)");
  expect(getComputedStyle(darkSea!).stroke).toBe("rgb(236, 236, 236)");
});

it("stays still while idle", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} state="idle" />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;

  for (const element of avatar.querySelectorAll("*")) {
    expect(motion(element)).toBe("none");
  }
  expect(getComputedStyle(part(avatar, "perch")).opacity).toBe("1");
});

it.each([
  ["duet", "orbit-front", "perch-working", "fallen"],
  ["chorus", "comet", "perch-working", "fail-arc"],
] as const)(
  "mounts %s layers only for the pose that needs them",
  async (kind, moving, still, failed) => {
    const avatar = (state: "idle" | "working" | "failed") => (
      <CaptainAvatar avatar={{ preset: "circle", color: "blue" }} kind={kind} state={state} />
    );
    await using screen = await render(avatar("idle"));
    const root = screen.container.querySelector("[data-captain-avatar]")!;
    const hasBox = (layer: string) => part(root, layer).getClientRects().length > 0;

    expect(hasBox("perch")).toBe(true);
    expect(part(root, moving)).toBeNull();
    expect(part(root, still)).toBeNull();
    expect(part(root, failed)).toBeNull();

    await screen.rerender(avatar("working"));
    expect(hasBox(moving)).toBe(!reducedMotion());
    expect(hasBox(still)).toBe(reducedMotion());
    expect(part(root, failed)).toBeNull();

    await screen.rerender(avatar("failed"));
    expect(part(root, moving)).toBeNull();
    expect(part(root, still)).toBeNull();
    expect(hasBox(failed)).toBe(true);
  },
);

it("draws Chorus as a Plum night sky with clouds, wave and sparkle, and no eyes", async () => {
  await using screen = await render(
    <CaptainAvatar
      avatar={{ preset: "circle", color: "orange" }}
      kind="chorus"
      size="hero"
      state="working"
    />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;
  const reduced = reducedMotion();

  expect(avatar.hasAttribute("data-captain-chorus")).toBe(true);
  expect(avatar.getAttribute("data-duet-palette")).toBe("plum");
  for (const name of ["sky", "cloud-far", "cloud-middle", "cloud-near", "wave", "perch"]) {
    expect(part(avatar, name)).not.toBeNull();
  }
  expect(motion(part(avatar, "comet"))).toBe(reduced ? "none" : "captain-creature-comet");
  expect(motion(part(avatar, "cloud-near"))).toBe(reduced ? "none" : "captain-creature-billow-a");
  expect(motion(part(avatar, "cloud-far"))).toBe("none");
});

it.each([
  ["failed", "fail-arc"],
  ["offline", "moon"],
] as const)("shows Chorus's %s weather", async (state, layer) => {
  await using screen = await render(
    <CaptainAvatar
      avatar={{ preset: "circle", color: "purple", palette: "plum" }}
      kind="chorus"
      size="hero"
      state={state}
    />,
  );
  const avatar = screen.container.querySelector<HTMLElement>("[data-captain-avatar]")!;
  await vi.waitFor(() => expect(getComputedStyle(part(avatar, layer)).opacity).toBe("1"), {
    timeout: 3000,
  });
});

it("uses the one-shot mount animation only when requested", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "triangle", color: "blue" }} animateOnMount />,
  );
  const avatar = screen.container.querySelector("[data-captain-avatar]");

  expect(avatar?.getAttribute("data-captain-animate-on-mount")).toBe("true");
  expect(
    avatar?.querySelector("[data-captain-creature]")?.getAttribute("data-captain-creature"),
  ).toBe("prism");
});
