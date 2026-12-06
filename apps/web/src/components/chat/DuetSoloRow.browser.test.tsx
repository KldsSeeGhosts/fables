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

it("lays a Solo card out as a title over its Solo, provider, model and time", async () => {
  await using screen = await render(
    <>
      <DuetSoloRow
        title="Inspect the nightly"
        status="done"
        driver="codex"
        model="GPT-6.2 Sol"
        elapsed={<span>4m 10s</span>}
        trigger={{}}
        selected
      />
      <DuetSoloRow title="Build installers" status="working" driver="claudeAgent" trigger={{}} />
    </>,
  );
  const done = screen.getByRole("button", { name: "Inspect the nightly, Done. Open Solo" });
  await expect.element(done).toHaveAttribute("aria-current", "true");
  const lines = done.element().querySelectorAll(":scope > span.grid > span");
  expect(lines[0]?.textContent).toBe("Inspect the nightly");
  // One element per meta part: the CSS separator goes between elements, so a part that renders
  // nothing leaves no dangling dot.
  expect([...(lines[1]?.children ?? [])].map((part) => part.textContent)).toEqual([
    "Solo",
    "Codex",
    "GPT-6.2 Sol",
    "4m 10s",
  ]);
  const working = screen.getByRole("button", { name: "Build installers, Working. Open Solo" });
  expect(working.element().getAttribute("aria-current")).toBeNull();
  expect(
    [...(working.element().querySelectorAll(":scope > span.grid > span")[1]?.children ?? [])].map(
      (part) => part.textContent,
    ),
  ).toEqual(["Solo", "Claude"]);
});
