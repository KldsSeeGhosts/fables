import {
  SKY_DISC_SVG,
  soloMoonSvg,
  soloProviderTone,
  svgDataUri,
  type SoloMoonPhase,
  type SoloMoonState,
} from "@t3tools/client-runtime/state/night-sky";

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { serverEnvironment } from "../../state/server";

const SKY_DISC_URI = svgDataUri(SKY_DISC_SVG);
const moonUris = new Map<string, string>();

function moonUri(driver: string | null | undefined, phase: SoloMoonPhase): string {
  const tone = soloProviderTone(driver);
  const key = `${tone.tone}:${phase}`;
  let uri = moonUris.get(key);
  if (uri === undefined) {
    uri = svgDataUri(soloMoonSvg(tone, phase));
    moonUris.set(key, uri);
  }
  return uri;
}

/**
 * A Solo as a moon: its phase is the state and its tone the provider. With `disc` it sits on the
 * night-sky disc, which stays dark in light themes. Decorative; callers keep the status in words.
 */
export function SoloMoon({
  driver,
  state,
  disc = false,
  className,
}: {
  driver: string | null | undefined;
  state: SoloMoonState;
  disc?: boolean;
  className?: string;
}) {
  const moon = (
    <img
      alt=""
      draggable={false}
      src={moonUri(driver, state.phase)}
      className={cn("select-none", disc ? "size-[60%]" : "size-full", state.dimmed && "opacity-50")}
    />
  );
  return (
    <span
      aria-hidden
      data-solo-moon={state.phase}
      data-solo-moon-dimmed={state.dimmed ? "" : undefined}
      className={cn("relative inline-grid shrink-0 place-items-center", className)}
    >
      {disc ? (
        <img alt="" draggable={false} src={SKY_DISC_URI} className="absolute inset-0 size-full" />
      ) : null}
      {disc ? <span className="relative grid size-full place-items-center">{moon}</span> : moon}
    </span>
  );
}

/**
 * The driver behind a provider instance, which picks a moon's tone. Selects one string, so a row
 * re-renders only when it changes. An instance the environment no longer lists falls back to its
 * id, which is the driver for default instances.
 */
export function useProviderInstanceDriver(
  environmentId: EnvironmentId,
  instanceId: string | null | undefined,
): string | null {
  const driver = useAtomValue(
    serverEnvironment.providersValueAtom(environmentId),
    (providers) =>
      providers?.find((provider) => provider.instanceId === instanceId)?.driver ?? null,
  );
  return driver ?? instanceId ?? null;
}
