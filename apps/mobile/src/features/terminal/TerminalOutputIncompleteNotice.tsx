import type { TerminalOutputIncompleteNotice as Notice } from "@t3tools/client-runtime/state/terminal";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Notice as NoticeView } from "../../components/ui/Notice";
import { formatBytes } from "../../lib/formatBytes";

/** A persistent line above a terminal whose server skipped output to keep up. */
export function TerminalOutputIncompleteNotice(props: { readonly notice: Notice | null }) {
  const gt = useGT();
  const [dismissedId, setDismissedId] = useState<number | null>(null);
  const notice = props.notice;
  if (notice === null || notice.id === dismissedId) return null;
  return (
    <View className="px-3 pb-2">
      <NoticeView
        icon="exclamationmark.triangle"
        message={
          notice.skippedBytes > 0 && !notice.hasUncountedOutput
            ? gt("Skipped {size} of output to keep up", { size: formatBytes(notice.skippedBytes) })
            : gt("Some output may be missing because the terminal fell behind")
        }
        dismissLabel={gt("Dismiss")}
        onDismiss={() => setDismissedId(notice.id)}
      />
    </View>
  );
}
