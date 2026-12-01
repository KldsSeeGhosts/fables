import { RegistryContext } from "@effect/atom-react";
import { act, useLayoutEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

interface NativeEvent {
  readonly value: string;
  readonly selection: { readonly start: number; readonly end: number };
  readonly eventCount: number;
}

interface NativeProps {
  readonly controlledDocumentJson: string;
  readonly onComposerChange: (event: { readonly nativeEvent: NativeEvent }) => void;
}

// Mirrors the Android editor (T3ComposerEditorView.setControlledDocumentJson): a document older
// than the view's own events is ignored, and events carry no reset stamp.
const native = vi.hoisted(() => ({
  text: "",
  eventCount: 0,
  deliver: null as ((event: NativeEvent) => void) | null,
}));

function NativeView(props: NativeProps) {
  const propsRef = useRef(props);
  useLayoutEffect(() => {
    native.text = "";
    native.eventCount = 0;
  }, []);
  useLayoutEffect(() => {
    propsRef.current = props;
    native.deliver = (event) => propsRef.current.onComposerChange({ nativeEvent: event });
  });
  const { controlledDocumentJson } = props;
  useLayoutEffect(() => {
    const document = JSON.parse(controlledDocumentJson) as {
      value: string;
      mostRecentEventCount: number;
    };
    if (document.mostRecentEventCount < native.eventCount) return;
    native.text = document.value;
  }, [controlledDocumentJson]);
  return null;
}

// A native edit whose event has not reached JS yet.
function pend(value: string): NativeEvent {
  native.eventCount += 1;
  native.text = value;
  return {
    value,
    selection: { start: value.length, end: value.length },
    eventCount: native.eventCount,
  };
}

vi.mock("expo", () => ({ requireNativeView: () => NativeView }));
// Vite resolves the platform-neutral module; Android uses the shared native editor.
vi.mock("../native/T3ComposerEditor", () => import("../native/T3ComposerEditor.native"));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("expo-paste-input", () => ({
  TextInputWrapper: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    systemColorsActive: false,
    fontFamilies: { regular: "System" },
  }),
}));
// Storage is out of scope here; commits succeed without touching disk.
vi.mock("../lib/generational-file", () => ({
  UNREADABLE: Symbol("unreadable"),
  loadGenerationalFile: async () => ({ contents: null, generation: 0, base: "absent" }),
  stageGeneration: async () => ({ commit: () => null, discard: () => undefined }),
}));
vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
  },
  File: class {
    exists = false;
    write() {}
  },
  Paths: { document: { uri: "file:///documents" } },
}));
vi.mock("./ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("./ui/AppText", () => ({ AppText: ({ children }: { children?: ReactNode }) => children }));
vi.mock("./ComposerContextSheet", () => ({ ComposerContextSheet: () => null }));
vi.mock("./AssistantCitationSheet", () => ({ AssistantCitationSheet: () => null }));
vi.mock("../features/threads/useOpenThreadLink", () => ({ useOpenThreadLink: () => vi.fn() }));
vi.mock("../state/peerLinks", () => ({ useLinkedEnvironments: () => [] }));
vi.mock("../state/model-mentions", () => ({ useModelMentions: () => [] }));
vi.mock("../state/preferences", async () => {
  const { Atom } = await import("effect/reactivity");
  return { mobilePreferencesAtom: Atom.make({ _tag: "Initial" }) };
});
vi.mock("../lib/composerContextClipboard", () => ({ importComposerContextClipboard: vi.fn() }));
vi.mock("../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../lib/nativeComposerTheme", () => ({ createNativeComposerTheme: () => ({}) }));
vi.mock("../lib/contextChipIconSource", () => ({ contextChipIconUri: () => "" }));
vi.mock("../features/settings/appearance/useScaledTextRole", () => ({
  useComposerTextRole: () => ({ fontSize: 16, lineHeight: 22 }),
}));
vi.mock("../lib/uuid", () => ({ uuidv4: () => "uuid", randomHex: () => "0000" }));
vi.mock("../state/assets", () => ({ assetEnvironment: {} }));
vi.mock("../state/attachments", () => ({ attachmentEnvironment: {} }));
vi.mock("../state/session", () => ({ environmentSession: {} }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => Symbol("rpc-command"),
  settlePromise: vi.fn(),
  squashAtomCommandFailure: vi.fn(),
}));

import { appAtomRegistry } from "../state/atom-registry";
import {
  clearComposerDraftContent,
  composerDraftHandoffsAtom,
  composerDraftsAtom,
  endComposerDraftEditorSession,
  getComposerDraftSnapshot,
  setComposerDraftText,
  transferComposerDraftContent,
  useComposerDraft,
  waitForComposerDraftsLoaded,
} from "../state/use-composer-drafts";
import { ComposerEditor } from "./ComposerEditor";

const SOURCE = "environment:failed-thread";
const TARGET = "new-task:restored-message";

function ThreadComposer({ draftKey }: { draftKey: string }) {
  const draft = useComposerDraft(draftKey);
  return (
    <ComposerEditor
      draftKey={draftKey}
      value={draft.text}
      onChangeText={(text) => setComposerDraftText(draftKey, text)}
    />
  );
}

/** The failed task's composer stays mounted while its edits move to the restored draft. */
async function renderRecoveredSource() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(native, { text: "", eventCount: 0, deliver: null });
  await waitForComposerDraftsLoaded();
  appAtomRegistry.set(composerDraftHandoffsAtom, {});
  appAtomRegistry.set(composerDraftsAtom, {});
  setComposerDraftText(TARGET, "Original prompt");
  setComposerDraftText(SOURCE, "Follow-up");
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadComposer draftKey={SOURCE} />
      </RegistryContext.Provider>,
    ),
  );
  expect(native.text).toBe("Follow-up");
  await act(async () => {
    await transferComposerDraftContent(SOURCE, TARGET);
  });
  // The editor keeps showing the moved text, and its edits apply to the restored draft.
  expect(native.text).toBe("Follow-up");
  expect(getComposerDraftSnapshot(TARGET).text).toBe("Original prompt\n\nFollow-up");
  return { [Symbol.asyncDispose]: async () => act(() => root.unmount()) };
}

it("drops an edit the closed recovery session sent before the view showed its reset", async () => {
  await using _screen = await renderRecoveredSource();
  const late = pend("Follow-up!");
  await act(async () => {
    endComposerDraftEditorSession(SOURCE);
    native.deliver!(late);
  });
  expect(appAtomRegistry.get(composerDraftsAtom)[SOURCE]).toBeUndefined();
  expect(getComposerDraftSnapshot(TARGET).text).toBe("Original prompt\n\nFollow-up");
  // The reset outranks the stale text in the view, and later typing applies normally.
  expect(native.text).toBe("");
  const typed = pend("n");
  await act(async () => native.deliver!(typed));
  expect(getComposerDraftSnapshot(SOURCE).text).not.toContain("Follow-up");
});

it("keeps a late edit off the failed thread after the restored draft is sent", async () => {
  await using _screen = await renderRecoveredSource();
  const late = pend("Follow-up!");
  await act(async () => {
    clearComposerDraftContent(TARGET);
    native.deliver!(late);
  });
  expect(appAtomRegistry.get(composerDraftsAtom)[SOURCE]).toBeUndefined();
  expect(getComposerDraftSnapshot(TARGET).text).toBe("");
  expect(native.text).toBe("");
});
