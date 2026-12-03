import { useState } from "react";

import { LRUCache } from "~/lib/lruCache";

// Right-panel tabs unmount when switched away, so section open state outlives the component.
const openSections = new LRUCache<boolean>(256, 64 * 1024);

export function usePullRequestSectionDisclosure(
  openKey: string | undefined,
  defaultOpen: boolean,
  revealCount: number,
) {
  const [open, setOpen] = useState<boolean | "revealed">(() =>
    openKey === undefined ? defaultOpen : (openSections.get(openKey) ?? defaultOpen),
  );
  const [seenRevealCount, setSeenRevealCount] = useState(0);
  const rememberOpen = (next: boolean) => {
    if (openKey !== undefined) openSections.set(openKey, next, 8 + openKey.length * 2);
  };
  if (revealCount !== seenRevealCount) {
    setSeenRevealCount(revealCount);
    if (revealCount > seenRevealCount) {
      rememberOpen(true);
      setOpen("revealed");
    }
  }
  return {
    open,
    setOpen(next: boolean) {
      rememberOpen(next);
      setOpen(next);
    },
  };
}
