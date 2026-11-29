import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("gt-react-native", () => ({
  useGT: () => (text: string, values?: Record<string, string>) =>
    text.replace(/\{(\w+)\}/g, (_, key: string) => values?.[key] ?? ""),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: (props: {
    readonly message: string;
    readonly dismissLabel: string;
    readonly onDismiss: () => void;
  }) => (
    <p>
      {props.message}
      <button aria-label={props.dismissLabel} onClick={props.onDismiss} />
    </p>
  ),
}));

import { TerminalOutputIncompleteNotice } from "./TerminalOutputIncompleteNotice";

it("stays dismissed until the server reports another skip", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(<TerminalOutputIncompleteNotice notice={{ id: 1, skippedBytes: 2048 }} />),
    );
    expect(container.textContent).toBe("Skipped 2.0 KB of output to keep up");

    act(() => container.querySelector("button")!.click());
    expect(container.textContent).toBe("");

    act(() => root.render(<TerminalOutputIncompleteNotice notice={null} />));
    act(() =>
      root.render(<TerminalOutputIncompleteNotice notice={{ id: 1, skippedBytes: 2048 }} />),
    );
    expect(container.textContent).toBe("");

    act(() =>
      root.render(
        <TerminalOutputIncompleteNotice
          notice={{ id: 2, skippedBytes: 2048, hasUncountedOutput: true }}
        />,
      ),
    );
    expect(container.textContent).toBe(
      "Some output may be missing because the terminal fell behind",
    );

    act(() => root.render(<TerminalOutputIncompleteNotice notice={null} />));
    expect(container.textContent).toBe("");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
