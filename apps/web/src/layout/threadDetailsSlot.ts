/** A Duet's sidebar can host the thread details card in place of its popover. The sidebar
 * registers an element here and the chat's card portals into it, so both share one set of
 * workspace controls instead of a read-only copy. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

const useThreadDetailsSlotStore = create<{
  slots: Readonly<Record<string, HTMLElement>>;
  /** Threads whose card is in their slot now, so the sidebar shows no fallback. */
  hosted: Readonly<Record<string, true>>;
}>(() => ({ slots: {}, hosted: {} }));

function setEntry<K extends "slots" | "hosted">(
  field: K,
  key: string,
  value: ReturnType<typeof useThreadDetailsSlotStore.getState>[K][string] | null,
  expected?: unknown,
) {
  useThreadDetailsSlotStore.setState((state) => {
    const current = state[field][key];
    if (value === null) {
      if (current === undefined || (expected !== undefined && current !== expected)) return state;
      const { [key]: _removed, ...rest } = state[field];
      return { [field]: rest };
    }
    if (current === value) return state;
    return { [field]: { ...state[field], [key]: value } };
  });
}

/** A ref callback for the sidebar's slot element. */
export function threadDetailsSlotRef(threadRef: ScopedThreadRef) {
  const key = scopedThreadKey(threadRef);
  return (element: HTMLElement | null) => {
    if (element === null) return;
    setEntry("slots", key, element);
    return () => setEntry("slots", key, null, element);
  };
}

/** A ref callback for the card's root while it sits in a slot. */
export function threadDetailsHostedRef(threadRef: ScopedThreadRef) {
  const key = scopedThreadKey(threadRef);
  return (element: HTMLElement | null) => {
    if (element === null) return;
    setEntry("hosted", key, true);
    return () => setEntry("hosted", key, null);
  };
}

export function useThreadDetailsSlot(threadRef: ScopedThreadRef): HTMLElement | null {
  const key = scopedThreadKey(threadRef);
  return useThreadDetailsSlotStore((state) => state.slots[key] ?? null);
}

export function useThreadDetailsHosted(threadRef: ScopedThreadRef | null): boolean {
  const key = threadRef ? scopedThreadKey(threadRef) : null;
  return useThreadDetailsSlotStore((state) => key !== null && state.hosted[key] === true);
}
