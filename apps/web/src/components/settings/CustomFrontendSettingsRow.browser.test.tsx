import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { CustomFrontendSettingsRow } from "./CustomFrontendSettingsRow";

function stubBridge(custom: boolean) {
  const chooseCustomFrontend = vi.fn(async (_server?: string) => undefined);
  const restoreBundledFrontend = vi.fn(async () => undefined);
  Object.assign(window, {
    desktopBridge: {
      chooseCustomFrontend,
      isCustomFrontend: () => custom,
      restoreBundledFrontend,
    },
  });
  return { chooseCustomFrontend, restoreBundledFrontend };
}

function clearBridge() {
  Reflect.deleteProperty(window, "desktopBridge");
}

it("opens the picker with no prefill and shows no Restore while bundled", async () => {
  const bridge = stubBridge(false);
  try {
    await using screen = await render(<CustomFrontendSettingsRow />);
    await expect.element(screen.getByText("Custom frontend", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Restore");
    await screen.getByRole("button", { name: "Choose…" }).click();
    expect(bridge.chooseCustomFrontend).toHaveBeenCalledOnce();
    expect(bridge.chooseCustomFrontend.mock.calls[0]?.[0]).toBeUndefined();
    expect(bridge.restoreBundledFrontend).not.toHaveBeenCalled();
  } finally {
    clearBridge();
  }
});

it("shows Restore only while a custom frontend is active", async () => {
  const bridge = stubBridge(true);
  try {
    await using screen = await render(<CustomFrontendSettingsRow />);
    await screen.getByRole("button", { name: "Restore" }).click();
    expect(bridge.restoreBundledFrontend).toHaveBeenCalledOnce();
  } finally {
    clearBridge();
  }
});

it("renders nothing without the desktop bridge", async () => {
  clearBridge();
  await using screen = await render(<CustomFrontendSettingsRow />);
  expect(screen.container.textContent).not.toContain("Custom frontend");
});
