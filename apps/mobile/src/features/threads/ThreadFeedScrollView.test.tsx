import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native-reanimated", () => ({
  default: {
    ScrollView: ({ keyboardDismissMode }: { readonly keyboardDismissMode?: string }) => (
      <div data-keyboard-dismiss-mode={keyboardDismissMode} />
    ),
  },
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({
  NativeScrollViewMarker: ({ children }: { readonly children: ReactNode }) => children,
}));

import { ThreadFeedGlassScrollView, ThreadFeedScrollView } from "./ThreadFeedScrollView";

it.each([
  { header: "standard", ScrollView: ThreadFeedScrollView },
  { header: "glass", ScrollView: ThreadFeedGlassScrollView },
])(
  "lets a drag on the iOS transcript dismiss the keyboard under the $header header",
  ({ ScrollView }) => {
    expect(renderToStaticMarkup(<ScrollView />)).toContain(
      'data-keyboard-dismiss-mode="interactive"',
    );
  },
);
