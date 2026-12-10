import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { DuetSoloHistory } from "./DuetSoloHistory";

/** A Duet's side pane lists every Solo it delegated; its details card covers the rest. */
export function DuetSidebar({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  return (
    <DuetSoloHistory key={scopedThreadKey(threadRef)} threadRef={threadRef} onClose={onClose} />
  );
}
