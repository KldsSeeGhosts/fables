import {
  EMPTY_TERMINAL_SESSION_STATE,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { Atom } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { TerminalOutputIncompleteNotice } from "./TerminalOutputIncompleteNotice";

it("stays dismissed until the server reports another skip", async () => {
  const session = Atom.make<TerminalSessionState>({
    ...EMPTY_TERMINAL_SESSION_STATE,
    outputIncomplete: { id: 1, skippedBytes: 300 * 1024 },
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <TerminalOutputIncompleteNotice sessionAtom={session} />
    </AppAtomRegistryProvider>,
    { router: false },
  );

  await expect.element(screen.getByText("Skipped 300 KB of output to keep up")).toBeVisible();
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();

  appAtomRegistry.set(session, {
    ...EMPTY_TERMINAL_SESSION_STATE,
    outputIncomplete: { id: 2, skippedBytes: 0 },
  });
  await expect
    .element(screen.getByText("Some output may be missing because the terminal fell behind"))
    .toBeVisible();

  appAtomRegistry.set(session, EMPTY_TERMINAL_SESSION_STATE);
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});
