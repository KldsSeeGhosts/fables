import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarCustomFrontendNotice } from "./SidebarCustomFrontendNotice";

const BRANCH = "ksg/preview-check/a-deliberately-long-branch-name-for-truncation";
const restoreBundledFrontend = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock(import("~/state/customFrontend"), async (importOriginal) => ({
  ...(await importOriginal()),
  customFrontendBranch: () => BRANCH,
  restoreBundledFrontend,
}));

it("keeps the end of a long branch visible and names it in full on hover", async () => {
  await using screen = await render(
    <div style={{ width: 240 }}>
      <SidebarCustomFrontendNotice />
    </div>,
  );
  const tail = page.getByText("truncation", { exact: true });
  await expect.element(tail).toBeVisible();
  const chipRight = screen.container.firstElementChild!.getBoundingClientRect().right;
  expect(tail.element().getBoundingClientRect().right).toBeLessThanOrEqual(chipRight);

  await page.getByText("Previewing", { exact: false }).hover();
  await expect.element(page.getByText(BRANCH, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Restore" }).click();
  expect(restoreBundledFrontend).toHaveBeenCalledOnce();
});
