import { useAtomValue } from "@effect/atom-react";
import {
  captainHandoffAbandonCopy,
  captainHandoffRecoveryCopy,
} from "@t3tools/client-runtime/state/captains";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { CaptainHandoffRecovery, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useStableCallback } from "../../lib/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useCaptainHandoffOfThread } from "./useCaptainsDirectory";

/** Above a Duet or Chorus composer while its reset handoff is pending or failed. */
export function CaptainHandoffRecoveryCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const recovery = useCaptainHandoffOfThread(props.environmentId, props.threadId);
  if (recovery === undefined) return null;
  return (
    <RecoveryActions
      key={JSON.stringify([props.environmentId, recovery.primaryThreadId])}
      environmentId={props.environmentId}
      recovery={recovery}
    />
  );
}

function RecoveryActions({
  environmentId,
  recovery,
}: {
  readonly environmentId: EnvironmentId;
  readonly recovery: CaptainHandoffRecovery;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allowed = useAtomValue(
    serverEnvironment.resolveCaptainHandoff.permissionAtom(environmentId),
  );
  const resolve = useAtomCommand(serverEnvironment.resolveCaptainHandoff, {
    label: "duet resolve handoff",
    reportFailure: false,
  });
  const selectDetail = useSelectWorkspaceDetail();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const inFlight = useRef(false);
  const confirmation = useRef<object | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native dialog callbacks can outlive the mounted recovery
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      confirmation.current = null;
    };
  }, []);
  const copy = captainHandoffRecoveryCopy(recovery, messages);
  const failed = recovery.state === "failed";

  const run = useStableCallback(async (action: "retry" | "abandon") => {
    if (!active.current || !allowed || inFlight.current || confirmation.current !== null) return;
    inFlight.current = true;
    setBusy(true);
    const result = await resolve({
      environmentId,
      input: { captainId: recovery.captainId, primaryThreadId: recovery.primaryThreadId, action },
    });
    inFlight.current = false;
    if (!active.current) return;
    setBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(
        action === "retry"
          ? gt("Could not retry the handoff.")
          : gt("Could not abandon the handoff."),
        String(squashAtomCommandFailure(result)),
      );
    } else if (action === "retry" && result.value.state === "failed") {
      Dialog.alert(
        gt("Retry did not finish the handoff."),
        captainHandoffRecoveryCopy(result.value, messages).description,
      );
    }
  });
  const abandon = () => {
    if (!allowed || inFlight.current || confirmation.current !== null) return;
    const token = {};
    confirmation.current = token;
    const abandonCopy = captainHandoffAbandonCopy(messages);
    Dialog.confirm({
      title: abandonCopy.title,
      message: abandonCopy.description,
      confirmText: abandonCopy.confirm,
      destructive: true,
      onConfirm: () => {
        if (confirmation.current !== token) return;
        confirmation.current = null;
        void run("abandon");
      },
      onCancel: () => {
        if (confirmation.current === token) confirmation.current = null;
      },
    });
  };
  const openPrevious = () =>
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(environmentId),
        threadId: String(recovery.previousThreadId),
      },
    });

  return (
    <View
      accessibilityRole={failed ? "alert" : undefined}
      className="mx-3 mb-2 gap-2 rounded-xl border border-border bg-screen p-3"
    >
      <View className="flex-row gap-2">
        <View className="pt-0.5">
          <SymbolView
            name={failed ? "exclamationmark.triangle" : "clock"}
            size={16}
            tintColorClassName={failed ? "accent-warning-foreground" : "accent-icon-muted"}
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-medium text-sm text-foreground">{copy.title}</Text>
          <Text className="text-sm text-foreground-muted">{copy.description}</Text>
        </View>
      </View>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          label={gt("Previous conversation")}
          tone="text"
          size="compact"
          onPress={openPrevious}
        />
        <Button
          label={gt("Abandon")}
          tone="secondary"
          size="compact"
          disabled={!allowed || busy}
          onPress={abandon}
        />
        <Button
          label={gt("Retry")}
          tone="secondary"
          size="compact"
          disabled={!allowed || busy}
          loading={busy}
          onPress={() => void run("retry")}
        />
      </View>
    </View>
  );
}
