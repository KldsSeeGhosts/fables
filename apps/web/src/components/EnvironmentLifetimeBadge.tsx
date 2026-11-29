import {
  type EnvironmentLifetimeCopy,
  environmentLifetimeCopy,
} from "@t3tools/client-runtime/environment-lifetime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { useMessages } from "gt-react";

import { serverEnvironment } from "../state/server";
import { usePreparedConnection } from "../state/session";
import { Badge } from "./ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** The SSH connection's descriptor wins: it marks servers that older launchers started unstamped. */
export function useEnvironmentLifetime(
  environmentId: EnvironmentId,
): EnvironmentLifetimeCopy | null {
  const messages = useMessages();
  const prepared = usePreparedConnection(environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const descriptor = Option.getOrUndefined(prepared)?.descriptor ?? config?.environment ?? null;
  return environmentLifetimeCopy(descriptor, messages);
}

export function EnvironmentLifetimeBadge({ environmentId }: { environmentId: EnvironmentId }) {
  const lifetime = useEnvironmentLifetime(environmentId);
  if (lifetime === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="outline"
            size="sm"
            aria-label={`${lifetime.label}. ${lifetime.description}`}
          />
        }
      >
        {lifetime.label}
      </TooltipTrigger>
      <TooltipPopup>{lifetime.description}</TooltipPopup>
    </Tooltip>
  );
}

/** The badge with its explanation spelled out, for forms that choose where work runs. */
export function EnvironmentLifetimeNote({ environmentId }: { environmentId: EnvironmentId }) {
  const lifetime = useEnvironmentLifetime(environmentId);
  if (lifetime === null) return null;
  return (
    <p className="flex items-baseline gap-1.5 text-meta text-muted-foreground">
      <Badge variant="outline" size="sm">
        {lifetime.label}
      </Badge>
      <span className="min-w-0">{lifetime.description}</span>
    </p>
  );
}
