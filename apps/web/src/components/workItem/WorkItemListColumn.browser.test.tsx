import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkItemListColumn } from "./WorkItemListColumn";

it("does not steal the find shortcut from a dialog or when the list is hidden", async () => {
  const scrollRef = createRef<HTMLDivElement>();
  const column = (maximizedAway: boolean) => (
    <>
      <WorkItemListColumn
        area="work-items"
        title="Work items"
        icon={null}
        refreshLabel="Refresh"
        refreshing={false}
        onRefresh={() => {}}
        providerMenu={null}
        searchInput={<input aria-label="Search work items" />}
        sortMenu={null}
        filtersMenu={null}
        savedViewsMenu={null}
        rightPanelOpen={maximizedAway}
        maximizedAway={maximizedAway}
        split={false}
        listBody={null}
        scrollRef={scrollRef}
      />
      <div role="dialog">
        <input aria-label="View name" />
      </div>
    </>
  );
  const dispatchFind = (target: EventTarget) => {
    const event = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  await using screen = await render(column(false));
  const dialogInput = screen.getByRole("textbox", { name: "View name" });
  await userEvent.click(dialogInput);
  expect(dispatchFind(dialogInput.element())).toBe(false);
  await expect.element(dialogInput).toHaveFocus();
  expect(dispatchFind(window)).toBe(true);
  await expect.element(screen.getByRole("textbox", { name: "Search work items" })).toHaveFocus();
  await screen.rerender(column(true));
  expect(dispatchFind(window)).toBe(false);
});
