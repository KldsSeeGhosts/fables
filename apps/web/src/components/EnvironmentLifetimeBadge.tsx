import {
  type EnvironmentLifetimeCopy,
  environmentLifetimeCopy,
  environmentLifetimeDescriptor,
} from "@t3tools/client-runtime/environment-lifetime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { useMessages } from "gt-react";

import { serverEnvironment } from "../state/server";
import { usePreparedConnection } from "../state/session";
import { Badge } from "./ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

function useEnvironmentLifetime(environmentId: EnvironmentId): EnvironmentLifetimeCopy | null {
  const messages = useMessages();
  const prepared = usePreparedConnection(environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const descriptor = environmentLifetimeDescriptor(
    config?.environment,
    Option.getOrUndefined(prepared)?.descriptor,
  );
  return environmentLifetimeCopy(descriptor, messages);
}

export function EnvironmentLifetimeBadge({ environmentId }: { environmentId: EnvironmentId }) {
  const lifetime = useEnvironmentLifetime(environmentId);
  if (lifetime === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="outline" size="sm" />} tabIndex={0}>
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
  return <EnvironmentLifetimeDetail lifetime={lifetime} />;
}

export function EnvironmentLifetimeDetail({ lifetime }: { lifetime: EnvironmentLifetimeCopy }) {
  return (
    <span className="block text-meta text-muted-foreground whitespace-normal wrap-anywhere">
      <span className="me-1.5 inline-block">
        <Badge variant="outline" size="sm">
          {lifetime.label}
        </Badge>
      </span>
      {lifetime.description}
    </span>
  );
}
