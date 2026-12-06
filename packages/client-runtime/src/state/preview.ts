import {
  HtmlPreviewColor,
  WS_METHODS,
  type HtmlPreviewTheme,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

const isHtmlPreviewColor = Schema.is(HtmlPreviewColor);

export function createPreviewEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const lifecycleScheduler = createAtomCommandScheduler();
  const statusScheduler = createAtomCommandScheduler();
  const selectedTheme = Atom.family((_key: string) => Atom.make<HtmlPreviewTheme | null>(null));
  const htmlPreviewThemeSubscription = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:preview:html-theme",
    idleTtlMs: 0,
    subscribe: ({
      key,
      threadId,
    }: {
      readonly key: string;
      readonly threadId: ScopedThreadRef["threadId"];
    }) =>
      Stream.unwrap(
        Effect.map(AtomRegistry.AtomRegistry, (registry) =>
          AtomRegistry.toStream(registry, selectedTheme(key)).pipe(
            Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
            Stream.switchMap((theme) =>
              theme === null
                ? Stream.empty
                : subscribe(WS_METHODS.subscribeHtmlPreviewTheme, { threadId, theme }),
            ),
          ),
        ),
      ),
  });
  const htmlPreviewTheme = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    // Keep the thread warm, not every theme it has used. The server uses the newest subscription.
    return Atom.writable(
      (get) => {
        get(selectedTheme(key));
        return get(htmlPreviewThemeSubscription({ environmentId, input: { key, threadId } }));
      },
      (ctx, theme: HtmlRenderTheme) => {
        ctx.set(selectedTheme(key), {
          appearance: theme.appearance,
          colors: Object.fromEntries(
            Object.entries(theme.variables).filter(([, value]) => isHtmlPreviewColor(value)),
          ),
        });
      },
    ).pipe(Atom.setIdleTTL(10_000));
  });
  const lifecycleConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { threadId: string } }) =>
      JSON.stringify([environmentId, input.threadId]),
  };
  return {
    htmlPreviewTheme: (ref: ScopedThreadRef) => htmlPreviewTheme(threadKey(ref)),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:preview:list",
      tag: WS_METHODS.previewList,
      // Web's `previewSessionSyncAtom` and mobile/Nitro's `threadPreviewTabsAtom` keep this mounted
      // while live preview events keep state current.
      idleTtlMs: 0,
      staleTimeMs: 5 * 60_000,
    }),
    events: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:preview:events",
      tag: WS_METHODS.subscribePreviewEvents,
      // Stream atoms publish only the last value per chunk; every preview event must arrive.
      transform: (stream) => stream.pipe(Stream.rechunk(1)),
    }),
    discoveredServers: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:preview:discovered-servers",
      tag: WS_METHODS.subscribeDiscoveredLocalServers,
      // Configured URLs are part of this atom's key. Dispose immediately so
      // unmounted projects stop contributing probe candidates on the server.
      idleTtlMs: 0,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:open",
      tag: WS_METHODS.previewOpen,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    resize: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:resize",
      tag: WS_METHODS.previewResize,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    adjust: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:adjust",
      tag: WS_METHODS.previewAdjust,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    close: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:close",
      tag: WS_METHODS.previewClose,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    clearProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:clear-profile",
      tag: WS_METHODS.previewClearProfile,
    }),
    reportProfiles: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:report-profiles",
      tag: WS_METHODS.previewReportProfiles,
      concurrency: { mode: "latest", key: ({ environmentId }) => environmentId },
    }),
    stopLocalServer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:stop-local-server",
      tag: WS_METHODS.previewStopLocalServer,
    }),
    reportStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:report-status",
      tag: WS_METHODS.previewReportStatus,
      scheduler: statusScheduler,
      concurrency: {
        mode: "latest",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.tabId]),
      },
    }),
  };
}
