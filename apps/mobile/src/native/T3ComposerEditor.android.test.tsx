import { act, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

interface Selection {
  readonly start: number;
  readonly end: number;
}

interface NativeEvent {
  readonly value: string;
  readonly selection: Selection;
  readonly eventCount: number;
  readonly resetGeneration?: number;
}

interface NativeProps {
  readonly controlledDocumentJson: string;
  readonly onComposerChange: (event: { readonly nativeEvent: NativeEvent }) => void;
  readonly onComposerSelectionChange: (event: { readonly nativeEvent: NativeEvent }) => void;
  readonly onComposerPasteImages: (event: {
    readonly nativeEvent: { readonly uris: readonly string[]; readonly resetGeneration?: number };
  }) => void;
}

// Mirrors T3ComposerEditorView.setControlledDocumentJson and ComposerRevision on Android.
// `stamped: false` is an editor built before Android stamped resets.
const native = vi.hoisted(() => ({
  stamped: true,
  text: "",
  selection: { start: 0, end: 0 },
  eventCount: 0,
  resetGeneration: 0,
  props: null as NativeProps | null,
}));

function NativeView(props: NativeProps) {
  const propsRef = useRef(props);
  useLayoutEffect(() => {
    propsRef.current = props;
    native.props = propsRef.current;
  });
  const { controlledDocumentJson } = props;
  useLayoutEffect(() => {
    const document = JSON.parse(controlledDocumentJson) as {
      value: string;
      selection: Selection | null;
      mostRecentEventCount: number;
      isNativeEcho: boolean;
      resetGeneration?: number;
    };
    const isReset = native.stamped && (document.resetGeneration ?? 0) > native.resetGeneration;
    if (!isReset && document.mostRecentEventCount < native.eventCount) return;
    if (isReset) native.resetGeneration = document.resetGeneration ?? 0;
    if (native.stamped) native.eventCount = document.mostRecentEventCount;
    if (!isReset && document.isNativeEcho && native.text !== document.value) return;
    native.text = document.value;
    native.selection = document.selection ?? {
      start: Math.min(native.selection.start, document.value.length),
      end: Math.min(native.selection.end, document.value.length),
    };
  }, [controlledDocumentJson]);
  return null;
}

/** A native edit or caret move whose event has not reached JS yet. */
function pend(value: string, selection: Selection = { start: value.length, end: value.length }) {
  native.eventCount += 1;
  native.text = value;
  native.selection = selection;
  return {
    value,
    selection,
    eventCount: native.eventCount,
    ...(native.stamped ? { resetGeneration: native.resetGeneration } : {}),
  };
}

function deliverChange(event: NativeEvent) {
  native.props!.onComposerChange({ nativeEvent: event });
}

function deliverSelection(event: NativeEvent) {
  native.props!.onComposerSelectionChange({ nativeEvent: event });
}

vi.mock("expo", () => ({ requireNativeView: () => NativeView }));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
// Its Android view takes over the nested editor's image paste with unstamped events.
const pasteWrapper = vi.hoisted(() => ({ rendered: 0 }));
vi.mock("expo-paste-input", () => ({
  TextInputWrapper: ({ children }: { children?: ReactNode }) => {
    pasteWrapper.rendered += 1;
    return children;
  },
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ systemColorsActive: false }),
}));
vi.mock("../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../lib/nativeComposerTheme", () => ({ createNativeComposerTheme: () => ({}) }));
vi.mock("../lib/contextChipIconSource", () => ({
  contextChipIconUri: () => "",
  modelChipIcon: () => ({ accent: "", tintsIcon: false }),
  modelChipIconUri: () => "",
}));

import { ComposerEditor } from "./T3ComposerEditor.native";

const drafts = {
  generation: 0,
  committed: { value: "", selection: { start: 0, end: 0 } },
  reset: (_value: string): void => undefined,
};

type OnPasteImages = (uris: readonly string[]) => void;

function Owner({ initial, onPasteImages }: { initial: string; onPasteImages: OnPasteImages }) {
  const [draft, setDraft] = useState({ value: initial, selection: { start: 0, end: 0 } });
  useLayoutEffect(() => {
    drafts.committed = draft;
    drafts.reset = (value) => {
      // The draft store raises the generation synchronously, before React renders the new text.
      drafts.generation += 1;
      setDraft({ value, selection: { start: value.length, end: value.length } });
    };
  });
  return (
    <ComposerEditor
      value={draft.value}
      selection={draft.selection}
      readResetGeneration={() => drafts.generation}
      onChangeText={(value) => setDraft((current) => ({ ...current, value }))}
      onSelectionChange={(selection) => setDraft((current) => ({ ...current, selection }))}
      onPasteImages={onPasteImages}
    />
  );
}

async function renderComposer({
  stamped = true,
  initial = "",
  onPasteImages = () => undefined,
}: { stamped?: boolean; initial?: string; onPasteImages?: OnPasteImages } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(native, {
    stamped,
    text: "",
    selection: { start: 0, end: 0 },
    eventCount: 0,
    resetGeneration: 0,
    props: null,
  });
  drafts.generation = 0;
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Owner initial={initial} onPasteImages={onPasteImages} />));
  return { [Symbol.asyncDispose]: async () => act(() => root.unmount()) };
}

/** Types `text` with every event delivered, leaving native and JS in agreement. */
async function type(text: string) {
  for (const character of text) {
    const event = pend(native.text + character);
    await act(async () => deliverChange(event));
  }
}

afterEach(() => {
  native.props = null;
});

it("drops text and caret events delivered after React renders a reset the editor had not seen", async () => {
  await using _screen = await renderComposer();
  await type("hello");
  // The editor runs ahead of JS: an edit, then a caret move.
  const lateText = pend("hello!");
  const lateCaret = pend("hello!", { start: 2, end: 2 });
  await act(async () => drafts.reset(""));
  // The reset applies even though the editor's revision is ahead of the payload.
  expect(native.text).toBe("");
  await act(async () => deliverChange(lateText));
  await act(async () => deliverSelection(lateCaret));
  expect(drafts.committed).toEqual({ value: "", selection: { start: 0, end: 0 } });
  expect(native.text).toBe("");

  await type("n");
  expect(drafts.committed.value).toBe("n");
  expect(native.text).toBe("n");
});

it("drops a stale caret event that would republish the replaced text", async () => {
  await using _screen = await renderComposer();
  await type("draft");
  const lateCaret = pend("draft", { start: 1, end: 1 });
  await act(async () => drafts.reset(""));
  await act(async () => deliverSelection(lateCaret));
  expect(drafts.committed).toEqual({ value: "", selection: { start: 0, end: 0 } });
  expect(native.text).toBe("");
});

it("drops events delivered before React renders the reset", async () => {
  await using _screen = await renderComposer();
  await type("hi");
  const late = pend("hi!");
  await act(async () => {
    drafts.reset("");
    deliverChange(late);
  });
  expect(drafts.committed.value).toBe("");
  expect(native.text).toBe("");
  await type("ok");
  expect(drafts.committed.value).toBe("ok");
});

it("keeps a retained editor's fresh input after it switches drafts", async () => {
  await using _screen = await renderComposer({ initial: "first" });
  expect(native.text).toBe("first");
  await type("!");
  const late = pend("first!?");
  await act(async () => drafts.reset("second"));
  await act(async () => deliverChange(late));
  expect(drafts.committed.value).toBe("second");
  expect(native.text).toBe("second");
  await type(" draft");
  expect(drafts.committed.value).toBe("second draft");
  expect(native.text).toBe("second draft");
});

it("accepts only current image pastes after a retained editor switches drafts", async () => {
  const onPasteImages = vi.fn<OnPasteImages>();
  await using _screen = await renderComposer({ onPasteImages });
  const late = { uris: ["content://images/old"], resetGeneration: native.resetGeneration };

  await act(async () => drafts.reset("new draft"));
  await act(async () => {
    native.props!.onComposerPasteImages({ nativeEvent: late });
    native.props!.onComposerPasteImages({
      nativeEvent: { uris: ["content://images/new"], resetGeneration: native.resetGeneration },
    });
  });

  expect(onPasteImages.mock.calls).toEqual([[["content://images/new"]]]);
});

it("receives keyboard, clipboard, and drop images only through the stamped editor event", async () => {
  const onPasteImages = vi.fn<OnPasteImages>();
  await using _screen = await renderComposer({ onPasteImages });
  expect(pasteWrapper.rendered).toBe(0);

  // Captured when the keyboard committed it, before a send reset the draft.
  const staleKeyboardImage = {
    uris: ["file:///cache/t3-composer-paste/old.gif"],
    resetGeneration: native.resetGeneration,
  };
  await act(async () => drafts.reset(""));
  const freshKeyboardImage = {
    uris: ["file:///cache/t3-composer-paste/new.gif"],
    resetGeneration: native.resetGeneration,
  };
  await act(async () => {
    native.props!.onComposerPasteImages({ nativeEvent: staleKeyboardImage });
    native.props!.onComposerPasteImages({ nativeEvent: freshKeyboardImage });
  });

  // A reset JavaScript started but the editor has not applied yet still owns later input.
  const beforeApply = {
    uris: ["content://images/drop.png"],
    resetGeneration: native.resetGeneration,
  };
  await act(async () => {
    drafts.reset("next");
    native.props!.onComposerPasteImages({ nativeEvent: beforeApply });
  });

  expect(onPasteImages.mock.calls).toEqual([[["file:///cache/t3-composer-paste/new.gif"]]]);
});

it("still applies resets from an editor built before Android stamped them", async () => {
  await using _screen = await renderComposer({ stamped: false });
  await type("old");
  const late = pend("old!");
  await act(async () => {
    drafts.reset("");
    deliverChange(late);
  });
  expect(drafts.committed.value).toBe("");
  expect(native.text).toBe("");
  await type("new");
  expect(drafts.committed.value).toBe("new");
  expect(native.text).toBe("new");
});
