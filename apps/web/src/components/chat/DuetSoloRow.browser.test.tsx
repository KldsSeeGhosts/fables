import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { DuetSoloRow } from "./DuetSoloRow";

it("names each Solo state and keeps offline Solos openable by keyboard", async () => {
  const open = vi.fn();
  const states = [
    ["working", "Working"],
    ["needs-input", "Needs you"],
    ["ready", "Done"],
    ["failed", "Failed"],
    ["stopped", "Stopped"],
    ["offline", "Offline"],
  ] as const;

  await using screen = await render(
    <>
      {states.map(([status, label]) => (
        <DuetSoloRow
          key={status}
          title={label + " release"}
          status={status}
          driver="codex"
          trigger={{ onClick: open }}
        />
      ))}
      <DuetSoloRow title="Waiting for thread" status="working" driver="codex" />
      <DuetSoloRow title="Loading thread" status="unknown" driver="codex" />
    </>,
  );

  for (const [, label] of states) {
    await expect
      .element(screen.getByRole("button", { name: label + " release, " + label + ". Open Solo" }))
      .toBeVisible();
  }
  (
    screen
      .getByRole("button", { name: "Offline release, Offline. Open Solo" })
      .element() as HTMLElement
  ).focus();
  await userEvent.keyboard("{Enter}");
  expect(open).toHaveBeenCalledOnce();
  await expect
    .element(screen.getByRole("button", { name: /Waiting for thread/ }))
    .not.toBeInTheDocument();
  expect(screen.container.querySelector("[data-duet-solo-row=unknown] button")).toBeNull();
});

it("draws each Solo as a provider-toned moon whose phase follows its state", async () => {
  await using screen = await render(
    <>
      <DuetSoloRow title="Queued" status="scheduled" driver="claudeAgent" />
      <DuetSoloRow title="Working" status="working" driver="claudeAgent" />
      <DuetSoloRow title="Waiting" status="needs-input" driver="codex" />
      <DuetSoloRow title="Done" status="done" driver="pi" />
      <DuetSoloRow title="Failed" status="failed" driver="pi" />
      <DuetSoloRow title="Stopped" status="stopped" driver="pi" />
    </>,
  );
  const moons = Array.from(screen.container.querySelectorAll<HTMLElement>("[data-solo-moon]"));
  expect(moons.map((moon) => moon.dataset.soloMoon)).toEqual([
    "queued",
    "working",
    "waiting",
    "done",
    "failed",
    "queued",
  ]);
  expect(moons[5]!.hasAttribute("data-solo-moon-dimmed")).toBe(true);
  const art = (moon: HTMLElement) =>
    decodeURIComponent(moon.querySelectorAll("img")[1]!.getAttribute("src")!);
  expect(art(moons[1]!)).toContain("#e5835f");
  expect(art(moons[3]!)).toContain("#6fc2b8");
  expect(moons.every((moon) => moon.getAttribute("aria-hidden") === "true")).toBe(true);
});
