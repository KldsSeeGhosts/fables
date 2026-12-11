import type { ThreadFeedActivity } from "@t3tools/client-runtime/work-log/thread-feed";
import type { AppSymbolName } from "../../components/ui/AppSymbol";

export const workLogSymbols = {
  agent: "robot",
  alert: { ios: "exclamationmark.triangle", android: "error" },
  brain: "brain",
  browser: { ios: "safari", android: "public" },
  check: { ios: "checkmark", android: "check" },
  command: { ios: "terminal", android: "terminal" },
  computer: "computer",
  code: "chevron.left.forwardslash.chevron.right",
  edit: { ios: "square.and.pencil", android: "edit" },
  eye: { ios: "eye", android: "visibility" },
  globe: { ios: "globe", android: "public" },
  search: "magnifyingglass",
  stop: "stop.fill",
  hammer: { ios: "hammer", android: "construction" },
  lock: { ios: "lock", android: "lock" },
  message: { ios: "bubble.left", android: "chat_bubble" },
  warning: { ios: "xmark", android: "close" },
  wrench: { ios: "wrench", android: "build" },
  zap: { ios: "bolt", android: "bolt" },
} as const satisfies Record<ThreadFeedActivity["icon"] | "brain", AppSymbolName | "computer">;
