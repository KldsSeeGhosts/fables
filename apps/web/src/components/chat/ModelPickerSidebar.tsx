import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderInstanceId } from "@t3tools/contracts";
import { memo, type Dispatch, type FocusEvent, type SetStateAction, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { PlusIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

type SidebarLayout = "vertical" | "horizontal";

const RAIL_BUTTON_BASE_CLASS =
  "relative isolate flex cursor-pointer items-center justify-center focus-visible:outline-none";
const RAIL_BUTTON_ACTIVE_CLASS =
  "rounded-control transition-colors hover:surface-ghost-hover focus-visible:surface-selected-soft";

function providerButtonClass(layout: SidebarLayout) {
  return cn(
    RAIL_BUTTON_BASE_CLASS,
    RAIL_BUTTON_ACTIVE_CLASS,
    layout === "horizontal"
      ? "size-8 shrink-0 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
      : "aspect-square w-full aria-pressed:bg-(--model-picker-selected,var(--accent))",
  );
}

function tooltipSide(layout: SidebarLayout) {
  return layout === "horizontal" ? ("bottom" as const) : ("left" as const);
}

function addProviderButtonClass(layout: SidebarLayout) {
  if (layout === "horizontal") {
    return cn(
      providerButtonClass(layout),
      "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
    );
  }
  return cn(
    RAIL_BUTTON_BASE_CLASS,
    "aspect-square w-full rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10",
    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
  );
}

function scrollHorizontalFocusIntoView(
  event: FocusEvent<HTMLButtonElement>,
  layout: SidebarLayout,
) {
  if (layout !== "horizontal") return;
  event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  selected: boolean;
  hovered: boolean;
  layout: SidebarLayout;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  setHoveredInstanceId: Dispatch<SetStateAction<ProviderInstanceId | null>>;
}) {
  const horizontal = props.layout === "horizontal";
  const isUnavailable = !isProviderInstancePickerReady(props.entry);
  const isContextDisabled = props.disabledInstanceIds?.has(props.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(props.entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showInstanceBadge = shouldShowInstanceBadge(props.entry, props.instanceEntries);
  const tooltip = isUnavailable
    ? describeUnavailableInstance(props.entry, props.messageResolver)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(props.entry) ?? props.entry.displayName)
      : props.entry.displayName;

  const button = (
    <Toolbar.Button
      className={cn(
        providerButtonClass(props.layout),
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={props.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      onMouseEnter={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onMouseLeave={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      onFocus={(event) => {
        props.setHoveredInstanceId(props.entry.instanceId);
        scrollHorizontalFocusIntoView(event, props.layout);
      }}
      onBlur={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={isUnavailable || isContextDisabled ? tooltip : props.entry.displayName}
    >
      <ProviderInstanceIcon
        driverKind={props.entry.driverKind}
        displayName={props.entry.displayName}
        accentColor={props.entry.accentColor}
        acpRegistryAgentId={props.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        className={cn("z-30", horizontal ? "size-5.5" : "size-6")}
        iconClassName={cn(
          horizontal && props.selected ? "text-accent-foreground" : "text-muted-foreground",
          !horizontal && "opacity-55",
          horizontal ? "size-5" : "size-5.5",
        )}
        indicatorBackground={
          props.hovered && !isDisabled
            ? "var(--muted)"
            : props.selected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
        {...(props.entry.accentColor ? { badgeClassName: "h-3 min-w-3 px-0.5 text-5xs" } : {})}
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? (
    <span className={cn("relative block", horizontal ? "shrink-0" : "w-full")}>{button}</span>
  ) : (
    button
  );

  return (
    <div
      className={cn("relative", horizontal ? "shrink-0" : "w-full")}
      data-model-picker-provider={props.entry.instanceId}
    >
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup side={tooltipSide(props.layout)} sideOffset={8} align="center">
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ProviderInstanceId | "favorites";
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  showFavorites?: boolean;
  /** Horizontal in compact chat popups; vertical in settings and other pickers. */
  layout?: SidebarLayout;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Pins an Add provider action under or after the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const layout = props.layout ?? "vertical";
  const horizontal = layout === "horizontal";
  const showFavorites = props.showFavorites ?? true;
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);

  const favoritesButton = showFavorites ? (
    <div
      className={cn("relative", horizontal ? "shrink-0" : "w-full")}
      data-model-picker-provider="favorites"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Toolbar.Button
              className={providerButtonClass(layout)}
              onClick={() => props.onSelectInstance("favorites")}
              onFocus={(event) => scrollHorizontalFocusIntoView(event, layout)}
              type="button"
              aria-label={m(msg("Favorites"))}
              aria-pressed={props.selectedInstanceId === "favorites"}
            >
              <StarIcon
                className={cn(
                  "shrink-0",
                  horizontal ? "size-4" : "size-4.5",
                  props.selectedInstanceId === "favorites"
                    ? cn("text-foreground", horizontal && "fill-current")
                    : cn("text-muted-foreground", !horizontal && "opacity-55"),
                )}
                aria-hidden
              />
            </Toolbar.Button>
          }
        />
        <TooltipPopup side={tooltipSide(layout)} sideOffset={8} align="center">
          <T>Favorites</T>
        </TooltipPopup>
      </Tooltip>
    </div>
  ) : null;

  const entries = props.instanceEntries.map((entry) => (
    <ModelPickerSidebarItem
      key={entry.instanceId}
      entry={entry}
      instanceEntries={props.instanceEntries}
      selected={props.selectedInstanceId === entry.instanceId}
      hovered={hoveredInstanceId === entry.instanceId}
      layout={layout}
      disabledInstanceIds={props.disabledInstanceIds}
      selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
      getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
      messageResolver={m}
      onSelectInstance={props.onSelectInstance}
      setHoveredInstanceId={setHoveredInstanceId}
    />
  ));

  const addProviderButton = props.onAddProvider ? (
    <div className={cn("shrink-0", horizontal ? "flex h-full items-center pe-2 ps-1" : "p-1 pt-0")}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toolbar.Button
              className={addProviderButtonClass(layout)}
              onClick={props.onAddProvider}
              type="button"
              aria-label={m(msg("Add provider"))}
            >
              <PlusIcon className={cn("shrink-0", horizontal ? "size-4" : "size-5")} aria-hidden />
            </Toolbar.Button>
          }
        />
        <TooltipPopup side={tooltipSide(layout)} sideOffset={8} align="center">
          <T>Add provider</T>
        </TooltipPopup>
      </Tooltip>
    </div>
  ) : null;

  return (
    <Toolbar.Root
      className={cn(
        horizontal
          ? "flex h-10 w-full shrink-0 flex-row items-center overflow-hidden pb-0.5 [@media(max-height:20rem)]:h-9"
          : "flex w-11 shrink-0 flex-col overflow-hidden bg-(--model-picker-rail)",
      )}
      data-model-picker-sidebar="true"
      data-layout={layout}
      aria-label={m(msg("Providers"))}
      orientation={horizontal ? "horizontal" : "vertical"}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (
          (!horizontal && event.key === "ArrowRight") ||
          (horizontal && event.key === "ArrowUp")
        ) {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      {horizontal && favoritesButton ? (
        <div className="flex h-full shrink-0 items-center ps-2 pe-1">{favoritesButton}</div>
      ) : null}
      <div
        data-model-picker-provider-scroll
        className={cn(
          "overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          horizontal ? "h-full min-w-0 flex-1 overflow-x-auto" : "min-h-0 flex-1 overflow-y-auto",
        )}
      >
        <div
          className={cn(
            "relative flex gap-1",
            horizontal ? "h-full min-w-max flex-row items-center px-1" : "min-h-full flex-col p-1",
          )}
        >
          {horizontal ? entries : favoritesButton}
          {!horizontal && favoritesButton ? (
            <div className="border-b border-transparent" aria-hidden="true" />
          ) : null}
          {horizontal ? null : entries}
        </div>
      </div>
      {addProviderButton}
    </Toolbar.Root>
  );
});
