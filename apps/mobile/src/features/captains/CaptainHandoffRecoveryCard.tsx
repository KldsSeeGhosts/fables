import { useAtomValue } from "@effect/atom-react";
import {
  captainHandoffAbandonCopy,
  captainHandoffRecoveryCopy,
} from "@t3tools/client-runtime/state/captains";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useCaptainHandoffOfThread } from "./useCaptainsDirectory";

/** Above a Duet or Chorus composer while its reset handoff is pending or failed. */
export function CaptainHandoffRecoveryCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const handoff = useCaptainHandoffOfThread(props.environmentId, props.threadId);
  const allowed = useAtomValue(
    serverEnvironment.resolveCaptainHandoff.permissionAtom(props.environmentId),
  );
  const resolve = useAtomCommand(serverEnvironment.resolveCaptainHandoff, {
    label: "duet resolve handoff",
    reportFailure: false,
  });
  const selectDetail = useSelectWorkspaceDetail();
  const [busy, setBusy] = useState(false);
  if (handoff === null) return null;
  const { captain, recovery } = handoff;
  const copy = captainHandoffRecoveryCopy(recovery, messages);
  const failed = recovery.state === "failed";

  const run = async (action: "retry" | "abandon") => {
    setBusy(true);
    const result = await resolve({
      environmentId: props.environmentId,
      input: { captainId: captain.id, primaryThreadId: recovery.primaryThreadId, action },
    });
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
  };
  const abandon = () => {
    const abandonCopy = captainHandoffAbandonCopy(messages);
    Dialog.confirm({
      title: abandonCopy.title,
      message: abandonCopy.description,
      confirmText: abandonCopy.confirm,
      destructive: true,
      onConfirm: () => void run("abandon"),
    });
  };
  const openPrevious = () =>
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(props.environmentId),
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
