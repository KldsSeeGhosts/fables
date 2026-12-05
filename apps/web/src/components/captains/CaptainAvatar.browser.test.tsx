import { CaptainAvatar } from "./CaptainAvatar";
import { expect, it } from "vite-plus/test";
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
