import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  linkedLabel: null as string | null,
  shellTitle: null as string | null,
}));

vi.mock("react-native", () => ({
  Pressable: (props: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
    accessibilityState?: { expanded?: boolean };
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-expanded={props.accessibilityState?.expanded}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { name: string }) => <i data-symbol={props.name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: (ref: unknown) =>
    ref !== null && state.shellTitle !== null ? { title: state.shellTitle } : null,
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: (environmentId: unknown) => ({
    presentation:
      environmentId !== null && state.linkedLabel !== null
        ? { entry: { target: { label: state.linkedLabel } } }
        : null,
  }),
}));
vi.mock("./thread-work-log", () => ({
  ThreadDisclosureChevron: (props: { expanded: boolean }) => (
    <i data-chevron={props.expanded ? "up" : "down"} />
  ),
}));

const { AgentMessageFoldHeader } = await import("./AgentMessageFoldHeader");

const LOCAL = EnvironmentId.make("local");
const LINKED = EnvironmentId.make("build-mac");
const SENDER = ThreadId.make("captain:fleet:0");

async function renderHeader(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    button: () => container.querySelector("button")!,
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("shows a handoff as its sender, machine and brief preview, and toggles it", async () => {
  state.shellTitle = null;
  state.linkedLabel = "Build Mac";
  const presentation = resolveUserMessagePresentation({
    id: "captain-peer-handoff-message:a61096c7-e114-4c49-8354-30d684739c38",
    role: "user",
    createdBy: "system",
    creationSource: "server",
    linkedSender: { environmentId: LINKED, threadId: SENDER, title: "Fleet" },
    text: "Work handoff from Fleet on Build Mac (source thread captain:fleet:0). The user approved this handoff in T3 Code.\n\nFix the staging deploy.\n\nDetails.",
  });
  expect(presentation).toMatchObject({ attribution: "agent", handoff: true });
  const onToggle = vi.fn();
  await using screen = await renderHeader(
    <AgentMessageFoldHeader
      environmentId={LINKED}
      senderThreadId={SENDER}
      senderTitle="Fleet"
      summary={presentation.text.split("\n", 1)[0]!}
      expanded={false}
      onToggle={onToggle}
      iconSubtleColor="#888"
      handoff={{ linked: true }}
    />,
  );
  const button = screen.button();
  expect(button.getAttribute("aria-label")).toBe("Fleet on Build Mac: Fix the staging deploy.");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.container.querySelector("[data-symbol]")?.getAttribute("data-symbol")).toBe(
    "arrow.uturn.forward",
  );
  expect(button.textContent).not.toContain("Work handoff");
  await act(async () => button.click());
  expect(onToggle).toHaveBeenCalledOnce();
});

it("keeps a local handoff to its sender name and other agent messages unchanged", async () => {
  state.shellTitle = "Fleet";
  state.linkedLabel = "Unused";
  await using local = await renderHeader(
    <AgentMessageFoldHeader
      environmentId={LOCAL}
      senderThreadId={SENDER}
      summary="Fix the staging deploy."
      expanded
      onToggle={() => {}}
      iconSubtleColor="#888"
      handoff={{ linked: false }}
    />,
  );
  expect(local.button().getAttribute("aria-label")).toBe("Fleet: Fix the staging deploy.");
  expect(local.button().getAttribute("aria-expanded")).toBe("true");

  await using agent = await renderHeader(
    <AgentMessageFoldHeader
      environmentId={LOCAL}
      senderThreadId={SENDER}
      summary="Review finished."
      expanded={false}
      onToggle={() => {}}
      iconSubtleColor="#888"
    />,
  );
  expect(agent.container.querySelector("[data-symbol]")?.getAttribute("data-symbol")).toBe(
    "bubble.left.and.bubble.right",
  );
});
