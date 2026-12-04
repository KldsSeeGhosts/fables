import "~/index.css";

import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2CaptainContextDiagnostics,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

const usage = deriveLatestContextWindowSnapshot(
  [],
  Schema.decodeSync(OrchestrationV2ProviderTurnTokenUsage)({
    usedTokens: 42_000,
    maxTokens: 200_000,
    updatedAt: "2026-12-04T00:00:00.000Z",
  }),
);

const diagnostics = (
  overrides: Partial<OrchestrationV2CaptainContextDiagnostics> = {},
): OrchestrationV2CaptainContextDiagnostics => ({
  mode: "full",
  complete: true,
  totalBytes: 6_144,
  maxBytes: 16_384,
  sections: [
    { name: "core", bytes: 4_096 },
    { name: "duetWorkRules", bytes: 2_048 },
  ],
  contentHash: "9f2c4e7a1b3d5f6e",
  transportOutcome: "delivered",
  ...overrides,
});

function renderContext(props: Parameters<typeof ThreadDetailsContext>[0]) {
  // The breakdowns remember their open state; each test starts collapsed.
  localStorage.clear();
  return render(
    <div className="grid w-80 grid-cols-[1rem_minmax(0,max-content)_minmax(min-content,1fr)] gap-x-1.5">
      <ThreadDetailsContext {...props} />
    </div>,
  );
}

describe("ThreadDetailsContext briefing", () => {
  it("leaves non-Captain threads unchanged", async () => {
    await using screen = await renderContext({ usage, captainContextDiagnostics: null });

    await expect.element(screen.getByRole("button", { name: /^Context:/ })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Briefing");
  });

  it("shows a full, complete briefing even before token usage arrives", async () => {
    await using screen = await renderContext({
      usage: null,
      captainContextDiagnostics: diagnostics(),
    });

    await expect.element(screen.getByText("N/A")).toBeVisible();
    const row = screen.getByRole("button", {
      name: "Briefing: 6.00 KB / 16.0 KB, Full, Complete, Delivered",
    });
    await expect.element(row).toHaveTextContent("Briefing38%");
    await userEvent.click(row);

    await expect.element(screen.getByText("Complete", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("9f2c4e7a1b3d5f6e")).toBeVisible();
    await expect.element(screen.getByText("Delivered", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("duetWorkRules")).toBeVisible();
    await expect.element(screen.getByText("2.00 KB")).toBeVisible();
  });

  it("shows trimmed sections with their omission reasons", async () => {
    await using screen = await renderContext({
      usage,
      captainContextDiagnostics: diagnostics({
        mode: "unchanged",
        complete: false,
        sections: [
          { name: "core", bytes: 4_096 },
          { name: "memories", bytes: 120, omissionReason: "Memories details omitted." },
        ],
      }),
    });

    await userEvent.click(
      screen.getByRole("button", { name: /^Briefing:.*Unchanged, Trimmed, Delivered$/ }),
    );
    await expect.element(screen.getByText("Trimmed", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Memories details omitted.")).toBeVisible();
    await expect.element(screen.getByText("120 B")).toBeVisible();
  });

  it.each([
    { transportOutcome: "dropped", label: "Dropped" },
    { transportOutcome: "fallback", label: "Fallback" },
  ] as const)("flags a $transportOutcome briefing", async ({ transportOutcome, label }) => {
    await using screen = await renderContext({
      usage,
      captainContextDiagnostics: diagnostics({ complete: false, transportOutcome }),
    });

    const row = screen.getByRole("button", { name: new RegExp(`Trimmed, ${label}$`) });
    await expect.element(row).toHaveTextContent(`Briefing${label}`);
    await userEvent.click(row);
    await expect.element(screen.getByText("Delivery")).toBeVisible();
    await expect
      .element(screen.getByRole("definition").filter({ hasText: label }))
      .toHaveClass(/text-warning-foreground/);
  });
});
