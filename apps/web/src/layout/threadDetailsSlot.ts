/** A Duet's sidebar can host the thread details card in place of its popover. The sidebar
 * registers an element here and the chat's card portals into it, so both share one set of
 * workspace controls instead of a read-only copy. */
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
  /** Mounted cards that could fill a thread's slot, oldest first. */
  claims: Readonly<Record<string, ReadonlyArray<Claim>>>;
  /** Cards in a thread's slot now, so the sidebar shows no fallback. A count, since an
   * outgoing card can detach after the incoming one attaches. */
  hosted: Readonly<Record<string, number>>;
}>(() => ({ slots: {}, claims: {}, hosted: {} }));

function withEntry<V>(record: Readonly<Record<string, V>>, key: string, value: V | null) {
  if (value !== null) return record[key] === value ? record : { ...record, [key]: value };
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** A thread can be mounted in several chats (another pane, kept under Settings); one card
 * fills the slot, preferring a chat on screen, so controls are never duplicated. */
function slotOwner(claims: ReadonlyArray<Claim> | undefined): string | null {
  return (claims?.find((claim) => claim.visible) ?? claims?.[0])?.id ?? null;
}

/** A ref callback for the sidebar's slot element. Pass the `scopedThreadKey` string so the
 * React Compiler keeps the callback stable while the thread stays the same. */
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

/** The sidebar's glance row hosts the card's usage tiles, claimed like the card itself. */
export const threadGlanceSlotKey = (threadKey: string) => `glance:${threadKey}`;

/** The slot this card fills, or null when there is none or another card fills it. */
export function useThreadDetailsSlot(
  threadRef: ScopedThreadRef,
  visible: boolean,
  slot: "details" | "glance" = "details",
): HTMLElement | null {
  const threadKey = scopedThreadKey(threadRef);
  const key = slot === "glance" ? threadGlanceSlotKey(threadKey) : threadKey;
  const id = useId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this mounted card as a candidate for the thread's slot and withdraws it on unmount or rescope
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

/** A ref callback for the card's root while it sits in a slot, keyed like `threadDetailsSlotRef`. */
export function threadDetailsHostedRef(key: string, onHosted?: () => void) {
  return (element: HTMLElement | null) => {
    if (element === null) return;
    const adjust = (delta: number) =>
      useThreadDetailsSlotStore.setState((state) => {
        const count = (state.hosted[key] ?? 0) + delta;
        return { hosted: withEntry(state.hosted, key, count > 0 ? count : null) };
      });
    adjust(1);
    onHosted?.();
    return () => adjust(-1);
  };
}

export function useThreadDetailsHosted(threadRef: ScopedThreadRef | null): boolean {
  const key = threadRef ? scopedThreadKey(threadRef) : null;
  return useThreadDetailsSlotStore((state) => key !== null && (state.hosted[key] ?? 0) > 0);
}

export function isThreadDetailsHosted(threadRef: ScopedThreadRef): boolean {
  return (useThreadDetailsSlotStore.getState().hosted[scopedThreadKey(threadRef)] ?? 0) > 0;
}
