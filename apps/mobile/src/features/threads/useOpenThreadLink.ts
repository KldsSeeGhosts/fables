import { RegistryContext } from "@effect/atom-react";
import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import { findCaptainMentionContact } from "@t3tools/client-runtime/composerThreadItems";
import type { CaptainId, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Alert } from "react-native";
import { useContext } from "react";

import { useLinkedEnvironments } from "../../state/peerLinks";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useOpenLinkedThread, useOpenLinkedThreadRead } from "./useOpenLinkedThread";

/**
 * Opens a thread that a link or chip in `viaEnvironmentId` points at: in place when this app is
 * connected to its environment, else read-only through `viaEnvironmentId`'s link to it.
 */
export function useOpenThreadLink(viaEnvironmentId: EnvironmentId | null) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const openThread = useOpenLinkedThread();
  const openLinkedRead = useOpenLinkedThreadRead();
  const linkedEnvironments = useLinkedEnvironments(viaEnvironmentId);
  const lookupCaptain = useAtomQueryRunner(serverEnvironment.captainPeerDirectory, {
    refresh: true,
  });
  const open = (thread: ScopedThreadRef, title: string | null) => {
    const label = linkedEnvironments.get(thread.environmentId);
    const own = registry.get(environmentPresentations.presentationAtom(thread.environmentId));
    if (
      viaEnvironmentId !== null &&
      label !== undefined &&
      resolveLinkedThreadOpen({
        environmentId: thread.environmentId,
        viaEnvironmentId,
        own: own ? { connected: own.connection.phase === "connected" } : undefined,
        linked: true,
      }) === "linked"
    ) {
      openLinkedRead(thread, { viaEnvironmentId, label }, title);
      return;
    }
    openThread({
      environmentId: String(thread.environmentId),
      threadId: String(thread.threadId),
    });
  };
  return (thread: ScopedThreadRef, title: string | null = null, captainId?: CaptainId) => {
    if (captainId === undefined) {
      open(thread, title);
      return;
    }
    const via =
      registry.get(environmentPresentations.presentationAtom(thread.environmentId))?.connection
        .phase !== "connected" &&
      viaEnvironmentId !== null &&
      linkedEnvironments.has(thread.environmentId)
        ? viaEnvironmentId
        : thread.environmentId;
    void lookupCaptain({
      environmentId: via,
      input: via === thread.environmentId ? {} : { environmentId: thread.environmentId },
    }).then((result) => {
      const current = findCaptainMentionContact(
        result._tag === "Success" ? result.value.captains : undefined,
        thread.environmentId,
        captainId,
      );
      if (current === undefined) {
        Alert.alert(gt`This captain's conversation is unavailable.`);
        return;
      }
      open({ environmentId: current.environmentId, threadId: current.threadId }, current.name);
    });
  };
}
