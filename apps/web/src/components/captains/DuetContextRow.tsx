import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { threadDetailsSlotRef, threadGlanceSlotKey } from "../../layout/threadDetailsSlot";

/**
 * The context window and its compact button under a Duet's name, whichever tab is open. The
 * chat's details card owns both, so it portals its context row into this slot.
 */
export function DuetContextRow({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <div
      ref={threadDetailsSlotRef(threadGlanceSlotKey(scopedThreadKey(threadRef)))}
      data-duet-context=""
      className="mx-3 mb-2 grid grid-cols-[1rem_minmax(0,max-content)_minmax(min-content,1fr)] gap-x-1.5 rounded-lg border border-(--duet-hairline) bg-(--duet-card) ps-2.5 pe-1.5 empty:hidden"
    />
  );
}
