import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const duetShell = vi.hoisted(() => ({ enabled: true }));
vi.mock(import("../../hooks/duetShell"), () => ({
  get duetShellEnabled() {
    return duetShell.enabled;
  },
}));

import { render } from "../../../test/render";
import { LayoutPaneContext, useLayoutPane } from "../../layout/layoutPaneContext";
import { findLayoutTabByContent } from "../../layout/layoutModel";
import { useLayoutStore } from "../../layout/layoutStore";
import { SettingsTabNotch } from "./SettingsTabNotch";

it("lists a settings page's kept siblings and + only in the standard shell", async () => {
  const originalLayout = useLayoutStore.getState().layout;
  const store = useLayoutStore.getState();
  store.reset();
  for (const threadId of ["captain:ye:0", "storage", "fleet"]) {
    store.openKeptTab({
      kind: "chat",
      target: {
        kind: "server",
        threadRef: scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(threadId)),
      },
    });
  }
  const settings = { kind: "settings", href: "/settings" } as const;
  store.openKeptTab(settings);
  const location = findLayoutTabByContent(useLayoutStore.getState().layout, settings)!;

  function Notch() {
    return (
      <LayoutPaneContext
        value={{ ...useLayoutPane(), paneId: location.pane.id, tabId: location.tab.id }}
      >
        <SettingsTabNotch icon={null}>Settings</SettingsTabNotch>
      </LayoutPaneContext>
    );
  }
  const siblings = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>("[data-layout-pane-tab]")].filter(
      (element) => element.dataset.layoutPaneTab !== location.tab.id,
    ).length;

  try {
    await using screen = await render(<Notch />);
    await expect.element(screen.getByText("Settings", { exact: true })).toBeVisible();
    expect(siblings(screen.container)).toBe(0);
    expect(screen.container.querySelector("[data-layout-new-tab]")).toBeNull();

    duetShell.enabled = false;
    // The mocked shell flag has no subscription, so remount to read it.
    await screen.rerender(<Notch key="standard" />);
    await expect.poll(() => siblings(screen.container)).toBe(3);
    expect(screen.container.querySelector("[data-layout-new-tab]")).not.toBeNull();
  } finally {
    duetShell.enabled = true;
    useLayoutStore.setState({ layout: originalLayout });
  }
});
