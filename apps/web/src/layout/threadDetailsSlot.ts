/** A thread's details live in the side pane, but its chat owns their state (the composer's
 * workspace choices, project scripts, git shortcuts). The pane registers a slot here and the
 * chat portals its details into it, so there is one set of controls and no read-only copy. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useId, useLayoutEffect } from "react";
import { create } from "zustand";

interface Claim {
  readonly id: string;
  readonly visible: boolean;
}

const useThreadDetailsSlotStore = create<{
  slots: Readonly<Record<string, HTMLElement>>;
  /** Mounted chats that could fill a thread's slot, oldest first. */
  claims: Readonly<Record<string, ReadonlyArray<Claim>>>;
}>(() => ({ slots: {}, claims: {} }));

function withEntry<V>(record: Readonly<Record<string, V>>, key: string, value: V | null) {
  if (value !== null) return record[key] === value ? record : { ...record, [key]: value };
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** A thread can be mounted in several chats (another pane, one kept under Settings); one fills
 * the slot, preferring a chat on screen, so controls are never duplicated. */
function slotOwner(claims: ReadonlyArray<Claim> | undefined): string | null {
  return (claims?.find((claim) => claim.visible) ?? claims?.[0])?.id ?? null;
}

/** A ref callback for the pane's slot element. Pass the `scopedThreadKey` string so the React
 * Compiler keeps the callback stable while the thread stays the same. */
export function threadDetailsSlotRef(key: string) {
  return (element: HTMLElement | null) => {
    if (element === null) return;
    useThreadDetailsSlotStore.setState((state) => ({
      slots: withEntry(state.slots, key, element),
    }));
    return () =>
      useThreadDetailsSlotStore.setState((state) =>
        state.slots[key] === element ? { slots: withEntry(state.slots, key, null) } : state,
      );
  };
}

/** The slot this chat fills, or null when the pane is closed or another chat fills it. */
export function useThreadDetailsSlot(
  threadRef: ScopedThreadRef,
  visible: boolean,
): HTMLElement | null {
  const key = scopedThreadKey(threadRef);
  const id = useId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this mounted chat as a candidate for the thread's slot and withdraws it on unmount or rescope
  useLayoutEffect(() => {
    useThreadDetailsSlotStore.setState((state) => ({
      claims: withEntry(state.claims, key, [
        ...(state.claims[key] ?? []).filter((claim) => claim.id !== id),
        { id, visible },
      ]),
    }));
    return () =>
      useThreadDetailsSlotStore.setState((state) => {
        const rest = (state.claims[key] ?? []).filter((claim) => claim.id !== id);
        return { claims: withEntry(state.claims, key, rest.length > 0 ? rest : null) };
      });
  }, [key, id, visible]);
  return useThreadDetailsSlotStore((state) =>
    slotOwner(state.claims[key]) === id ? (state.slots[key] ?? null) : null,
  );
}

/** Whether the thread's details pane is on screen. */
export function useThreadDetailsShown(threadRef: ScopedThreadRef | null): boolean {
  const key = threadRef ? scopedThreadKey(threadRef) : null;
  return useThreadDetailsSlotStore((state) => key !== null && key in state.slots);
}

export function isThreadDetailsShown(threadRef: ScopedThreadRef): boolean {
  return scopedThreadKey(threadRef) in useThreadDetailsSlotStore.getState().slots;
}

/** Whether a mounted chat can fill the thread's slot; without one the pane has nothing to show. */
export function useThreadDetailsClaimed(threadRef: ScopedThreadRef): boolean {
  const key = scopedThreadKey(threadRef);
  return useThreadDetailsSlotStore((state) => (state.claims[key]?.length ?? 0) > 0);
}
