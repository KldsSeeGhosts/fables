import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { PullRequestChecksPopover } from "./PullRequestChecksPopover";

it("keeps checks popover clicks from opening the parent pull request row", async () => {
  const onSelect = vi.fn();
  await using screen = await render(
    <div role="group" onClick={onSelect}>
      <button type="button">Open PR</button>
      <PullRequestChecksPopover
        checksState="failing"
        checks={[
          { name: "Lint", status: "failure", description: null, url: null },
          { name: "Test", status: "success", description: null, url: null },
        ]}
      />
    </div>,
  );

  await userEvent.click(
    screen.getByRole("button", { name: "Checks: Some checks were not successful" }),
  );
  await userEvent.click(page.getByRole("button", { name: "Show all" }));
  await expect.element(page.getByText("Test", { exact: true })).toBeInTheDocument();
  expect(onSelect).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Open PR" }));
  expect(onSelect).toHaveBeenCalledOnce();
});
