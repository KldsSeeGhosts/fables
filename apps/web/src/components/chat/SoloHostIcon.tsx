import type {
  resolveEnvironmentMachineKind,
  EnvironmentId,
  OrchestrationV2RemoteTaskChild,
} from "@t3tools/contracts";
import { useEnvironment } from "../../state/environments";
import { EnvironmentMachineIcon, LucideLike } from "../EnvironmentMachineIcon";

type HostConfig = Parameters<typeof resolveEnvironmentMachineKind>[0];
export type RemoteSoloHost = Pick<OrchestrationV2RemoteTaskChild, "environmentId" | "label">;

export function useSoloHost(environmentId: EnvironmentId | null, savedLabel?: string) {
  const machine = useEnvironment(environmentId);
  const config = machine?.serverConfig ?? null;
  const label = savedLabel?.trim() || machine?.label.trim() || config?.environment.label || null;
  return { config, label };
}

export function RemoteSoloHostIcon({ remote }: { remote: RemoteSoloHost }) {
  const machine = useEnvironment(remote.environmentId);
  return <SoloHostIcon config={machine?.serverConfig ?? null} label={remote.label} />;
}

export function SoloHostIcon({ config, label }: { config: HostConfig; label: string }) {
  const platform = config?.environment.platform;
  const kind =
    platform?.machine ??
    config?.settings?.environmentIcon ??
    (platform?.os === "windows" ? "desktop" : "server");
  return (
    <span role="img" aria-label={label} data-duet-solo-machine className="inline-flex shrink-0">
      {kind === "laptop" && platform?.os === "linux" ? (
        <LucideLike aria-hidden className="size-4">
          <path d="M4 16V5h16v11M4 16h16l3 3H1zM9 8l3 4 3-4" />
        </LucideLike>
      ) : kind === "mac-studio" ? (
        <LucideLike aria-hidden className="size-4">
          <path d="M2 10q0-1 1-2l3-3h12l3 3q1 1 1 2v7q0 2-2 2H4q-2 0-2-2zM2 10h20M6 15h1m3 0h1m7 0h.01" />
        </LucideLike>
      ) : (
        <EnvironmentMachineIcon aria-hidden kind={kind} className="size-4" />
      )}
    </span>
  );
}
