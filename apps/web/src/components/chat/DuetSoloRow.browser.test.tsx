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
          avatar={null}
          trigger={{ onClick: open }}
        />
      ))}
      <DuetSoloRow title="Waiting for thread" status="working" avatar={null} />
      <DuetSoloRow title="Loading thread" status="unknown" avatar={null} />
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
