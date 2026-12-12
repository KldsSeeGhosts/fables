import { CaptainAvatar, type CaptainAvatarState } from "./CaptainAvatar";
import { ChorusSkyMotion } from "./ChorusSkyMotion";
import { SoloMoon } from "../chat/SoloMoon";
import { duetAvatar } from "@t3tools/client-runtime/state/captain-palette";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";

const avatarIn = (root: ParentNode) => root.querySelector<HTMLElement>("[data-captain-avatar]")!;

it("draws a stored shape as its static emblem art", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "drop", color: "purple" }} size="hero" state="working" />,
  );
  const avatar = avatarIn(screen.container);
  expect(avatar.getAttribute("data-captain-emblem")).toBe("paper-boat");
  expect(avatar.getAttribute("aria-hidden")).toBe("true");
  const image = avatar.querySelector("img")!;
  expect(image.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
  expect(image.getAttribute("alt")).toBe("");
  expect(getComputedStyle(avatar).animationName).toBe("none");
});

it("draws Chorus as the night sky whatever its stored avatar", async () => {
  await using screen = await render(
    <CaptainAvatar avatar={{ preset: "circle", color: "orange" }} kind="chorus" />,
  );
  expect(avatarIn(screen.container).getAttribute("data-captain-emblem")).toBe("night-sky");
});

it("dims an offline emblem and greys an archived one", async () => {
  await using screen = await render(
    <>
      <CaptainAvatar avatar={{ preset: "circle", color: "purple" }} state="offline" />
      <CaptainAvatar avatar={{ preset: "circle", color: "purple" }} state="archived" />
    </>,
  );
  const [offline, archived] =
    screen.container.querySelectorAll<HTMLElement>("[data-captain-avatar]");
  expect(getComputedStyle(offline!).opacity).toBe("0.55");
  expect(getComputedStyle(offline!).filter).toContain("saturate(0.25)");
  expect(getComputedStyle(archived!).filter).toContain("grayscale");
});

const loops = (node: Element) =>
  node
    .getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getTiming().iterations === Infinity);

it("sweeps on hover, runs one phased beacon per layer while working and settles when work ends", async () => {
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const row = (state: CaptainAvatarState) => (
    <button type="button">
      <CaptainAvatar
        avatar={duetAvatar("lighthouse")}
        captainId="duet-beacon"
        size="sidebar"
        state={state}
      />
      Beacon
    </button>
  );
  await using screen = await render(row("idle"));
  const avatar = avatarIn(screen.container);
  await vi.waitFor(() =>
    expect(avatar.style.getPropertyValue("--visible-animation-state")).toBe("running"),
  );
  expect(avatar.getAnimations({ subtree: true })).toHaveLength(0);
  await screen.getByRole("button", { name: "Beacon" }).hover();
  const beam = avatar.querySelector<HTMLElement>('[data-sky-layer="beam-right"]')!;
  expect(beam.getAnimations()[0]?.effect?.getTiming().duration).toBe(1100);

  await screen.rerender(row("working"));
  expect(loops(avatar)).toHaveLength(4);
  expect(beam.getAnimations()[0]?.effect?.getTiming().delay).toBeLessThan(0);
  await screen.rerender(row("waiting"));
  expect(loops(avatar)).toHaveLength(0);
  const nod = avatar.querySelector<HTMLElement>("[data-emblem-moment]")!;
  expect(nod.getAnimations()[0]?.effect?.getTiming().duration).toBe(420);
  await screen.rerender(row("offline"));
  expect(loops(avatar)).toHaveLength(0);
  expect(nod.getAnimations()).toHaveLength(0);
  expect(beam.getAnimations()).toHaveLength(0);
});

it("takes the Duet loops off the compositor when hidden, reduced or forced colors are active", async () => {
  using focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const query = window.matchMedia.bind(window);
  const reduce = query("(prefers-reduced-motion: reduce)");
  const forced = query("(forced-colors: active)");
  let reduced = false;
  let highContrast = false;
  Object.defineProperty(reduce, "matches", { get: () => reduced });
  Object.defineProperty(forced, "matches", { get: () => highContrast });
  using _media = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((text) =>
      text === reduce.media ? reduce : text === forced.media ? forced : query(text),
    );
  const view = (offscreen: boolean) => (
    <div className={offscreen ? "fixed top-[200vh]" : undefined}>
      <CaptainAvatar avatar={duetAvatar("paper-boat")} size="hero" state="working" />
      <CaptainAvatar avatar={duetAvatar("paper-boat")} size="header" state="working" />
    </div>
  );
  await using screen = await render(view(false));
  const [hero, header] = screen.container.querySelectorAll("[data-captain-avatar]");
  await vi.waitFor(() => expect(loops(hero!)).toHaveLength(4));
  expect(loops(header!)).toHaveLength(0);
  await screen.rerender(view(true));
  await vi.waitFor(() => expect(loops(hero!)).toHaveLength(0));
  await screen.rerender(view(false));
  await vi.waitFor(() => expect(loops(hero!)).toHaveLength(4));

  reduced = true;
  reduce.dispatchEvent(new Event("change"));
  expect(loops(hero!)).toHaveLength(0);
  reduced = false;
  reduce.dispatchEvent(new Event("change"));
  expect(loops(hero!)).toHaveLength(4);
  highContrast = true;
  forced.dispatchEvent(new Event("change"));
  expect(loops(hero!)).toHaveLength(0);

  highContrast = false;
  forced.dispatchEvent(new Event("change"));
  expect(loops(hero!)).toHaveLength(4);
  focus.mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  expect(loops(hero!)).toHaveLength(0);
});

it("keeps Chorus starless at rest, shoots a star on activity, and transitions Solo moons without giving stopped or tiny working moons a loop", async () => {
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const scene = (
    online: boolean,
    activity: string | null,
    status: "working" | "needs-input" | "stopped",
  ) => (
    <>
      <div className="relative h-28 w-64">
        <ChorusSkyMotion online={online} activity={activity} />
      </div>
      <SoloMoon driver="codex" state={soloMoonState(status)} size={56} disc className="size-14" />
      <SoloMoon driver="codex" state={soloMoonState(status)} className="size-4" />
    </>
  );
  await using screen = await render(scene(true, null, "working"));
  const patch = screen.container.querySelector("[data-chorus-shooting-star]")!.parentElement!
    .parentElement!;
  const [disc, mini] = screen.container.querySelectorAll("[data-solo-moon]");
  await vi.waitFor(() => expect(loops(disc!)).toHaveLength(2));
  // Chorus scrolls with the list, so it draws no resting stars and runs no loops.
  expect(patch.querySelectorAll("circle")).toHaveLength(0);
  expect(loops(patch)).toHaveLength(0);
  expect(loops(mini!)).toHaveLength(0);
  const terminator = disc!.querySelector('[data-moon-layer="terminator"]')!;
  expect(
    terminator.getAnimations().map((animation) => animation.effect?.getTiming().duration),
  ).toEqual([700, 3600]);

  await screen.rerender(scene(true, "routing", "needs-input"));
  expect(
    patch.querySelector("[data-chorus-shooting-star]")!.getAnimations()[0]?.effect?.getTiming()
      .duration,
  ).toBe(900);
  await vi.waitFor(() => expect(loops(mini!)).toHaveLength(1));
  expect(
    mini!.querySelector('[data-moon-layer="spark"]')!.getAnimations()[0]?.effect?.getTiming()
      .duration,
  ).toBe(2800);

  await screen.rerender(scene(false, null, "stopped"));
  expect(loops(patch)).toHaveLength(0);
  expect(loops(mini!)).toHaveLength(0);
  expect(loops(disc!)).toHaveLength(0);
  expect(disc!.hasAttribute("data-solo-moon-dimmed")).toBe(true);
});
