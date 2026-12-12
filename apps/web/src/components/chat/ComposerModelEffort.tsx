import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  isReasoningControl,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor, RuntimeMode } from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  GaugeIcon,
  InfinityIcon,
  WorkflowIcon,
  ZapIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, use, useRef, useState } from "react";

import { m, type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Switch } from "../ui/switch";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import {
  composerFloatingLayerProps,
  focusRequestedPermission,
  takeOpenTarget,
} from "./composerEventScope";
import { EffortGlyph, resolveEffortGlyph } from "./EffortGlyph";
import { useComposerMenuState } from "./useComposerMenuState";
import { DockedPickerContext } from "./ProviderModelPicker";
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  TraitsMenuContent,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

/** Service tiers, Claude's Fast mode, and Ultracode sit in the footer, not the column. */
function splitSpeed(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = toggles.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = toggles.find((descriptor) => descriptor.id === "ultracode") ?? null;
  return {
    speedSelect,
    fastToggle,
    ultracodeToggle,
    columnSelects: selects.filter((descriptor) => descriptor !== speedSelect),
    columnToggles: toggles.filter(
      (descriptor) => descriptor !== fastToggle && descriptor !== ultracodeToggle,
    ),
  };
}

function binaryFastSpeedSelect(descriptor: SelectDescriptor | null) {
  if (!descriptor) return null;
  const choices = selectableProviderOptionChoices(descriptor);
  if (choices.length !== 2) return null;
  const standard =
    choices.find((choice) => choice.id === "standard" || choice.id === "default") ??
    choices.find((choice) => choice.isDefault);
  const fast = standard ? choices.find((choice) => choice !== standard) : undefined;
  return standard && fast ? { descriptor, standard, fast } : null;
}

function controlHasChoices(control: ColumnControl) {
  return (
    control.kind === "boolean" || selectableProviderOptionChoices(control.descriptor).length > 0
  );
}

type ColumnControl =
  | { kind: "select"; descriptor: SelectDescriptor }
  | { kind: "boolean"; descriptor: BooleanDescriptor };

/** Rarely changed access programs: quiet in the full column, omitted from compact and options-only popups. */
const QUIET_COLUMN_OPTION_IDS = new Set(["cyberAccessProgram"]);

function hidesQuietColumnControl(
  descriptorId: string,
  input: { compact: boolean; optionsOnly: boolean },
) {
  return QUIET_COLUMN_OPTION_IDS.has(descriptorId) && (input.compact || input.optionsOnly);
}

/** Whether another model option is visible in this picker presentation. */
function showsColumnControl(
  control: ColumnControl,
  input: { compact: boolean; optionsOnly: boolean; modelIsUnavailable: boolean },
) {
  if (hidesQuietColumnControl(control.descriptor.id, input)) {
    return false;
  }
  return !input.compact || input.modelIsUnavailable || controlHasChoices(control);
}

/**
 * The column lists the model's reasoning levels under the header that names it. Other options,
 * such as an agent's session mode, sit below as one row each.
 */
function columnControls(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const { columnSelects, columnToggles } = splitSpeed(selects, toggles);
  const controls: ReadonlyArray<ColumnControl> = [
    ...columnSelects.map((descriptor) => ({ kind: "select" as const, descriptor })),
    ...columnToggles.map((descriptor) => ({ kind: "boolean" as const, descriptor })),
  ];
  const effort = controls.find((control) => isReasoningControl(control.descriptor)) ?? null;
  return { effort, others: controls.filter((control) => control !== effort) };
}

/** The reasoning chip keeps the effort display preference, spells out Fast, and marks Ultracode. */
export function describeComposerEffort(
  traits: TraitsSelectionInput | null,
  effortDisplay: EffortDisplay,
  size: ComposerControlSize,
  resolve: MessageResolver = m,
): { suffix: ReactNode; detail: string | null } {
  if (!traits) return { suffix: null, detail: null };
  const visibility = getTraitsSectionVisibility({ ...traits, resolve });
  if (!visibility.hasAnyControls) return { suffix: null, detail: null };
  const modelSelection =
    traits.instanceId && traits.model
      ? { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] }
      : null;
  const reasoning =
    columnControls(visibility.selectDescriptors, visibility.booleanDescriptors).effort
      ?.descriptor ?? null;
  const descriptors = visibility.descriptors.filter(
    (descriptor) =>
      isReasoningControl(descriptor) ||
      descriptor.id === "serviceTier" ||
      descriptor.id === "fastMode" ||
      descriptor.id === "ultracode",
  );
  if (descriptors.length === 0) return { suffix: null, detail: null };
  const display = buildTraitsTriggerDisplay(
    {
      descriptors,
      primarySelectDescriptorId: reasoning?.type === "select" ? reasoning.id : null,
      ultrathinkPromptControlled: visibility.ultrathinkPromptControlled,
      modelSelection,
      reportedModelSelection: traits.reportedModelSelection,
    },
    resolve,
  );
  const ultrathink =
    visibility.ultrathinkPromptControlled && reasoning === visibility.primarySelectDescriptor;
  const glyph =
    reasoning?.type === "select"
      ? resolveEffortGlyph(
          reasoning,
          ultrathink
            ? "ultrathink"
            : getDescriptorStringValue(reasoning, modelSelection, traits.reportedModelSelection),
        )
      : null;
  // Workflow levels such as Ultracode always show their name; the setting names every level.
  const word = glyph
    ? (glyph.special ?? (effortDisplay === "label" ? glyph.label : null))
    : !reasoning
      ? null
      : reasoning.type === "boolean"
        ? reasoning.currentValue === true
          ? resolve(msg`${{ option: reasoning.label }} On`)
          : resolve(msg`${{ option: reasoning.label }} Off`)
        : ultrathink
          ? "Ultrathink"
          : (getProviderOptionCurrentLabel(
              reasoning,
              modelSelection,
              traits.reportedModelSelection,
            ) ?? (reasoning.id === "thinking" ? reasoning.label : null));
  const fast = display.speedLabel === "Fast" || display.speedLabel === "Ultrafast";
  return {
    detail: display.label || resolve(msg("Fast mode")),
    suffix: (
      <>
        {word || !glyph ? (
          <>
            <GaugeIcon aria-hidden="true" className="size-3" />
            <span data-composer-control-label className="max-w-24 truncate">
              {word ?? (fast ? display.speedLabel : resolve(msg("Fast mode")))}
            </span>
          </>
        ) : glyph ? (
          <EffortGlyph count={glyph.count} filled={glyph.filled} size={size} />
        ) : null}
        {fast && (word || glyph) ? (
          <span data-composer-control-label>{display.speedLabel}</span>
        ) : null}
        {display.ultracode ? (
          <WorkflowIcon aria-hidden="true" data-composer-control-icon className="size-3" />
        ) : null}
      </>
    ),
  };
}

/** Model-specific options stay beside the fixed-width model list. */
export function hasComposerModelOptions(
  input: TraitsSelectionInput | null,
  { optionsOnly = false }: { optionsOnly?: boolean } = {},
) {
  if (!input) return false;
  const visibility = getTraitsSectionVisibility(input);
  return columnControls(visibility.selectDescriptors, visibility.booleanDescriptors).others.some(
    (control) =>
      showsColumnControl(control, {
        compact: false,
        optionsOnly,
        modelIsUnavailable: visibility.modelIsUnavailable,
      }),
  );
}

/** Reasoning, Fast, or another editable model option belongs in the compact picker's lower deck. */
export function hasComposerPickerControls(input: TraitsSelectionInput | null) {
  if (!input) return false;
  const visibility = getTraitsSectionVisibility(input);
  const controls = columnControls(visibility.selectDescriptors, visibility.booleanDescriptors);
  const { fastToggle, speedSelect } = splitSpeed(
    visibility.selectDescriptors,
    visibility.booleanDescriptors,
  );
  return (
    (controls.effort !== null && controlHasChoices(controls.effort)) ||
    controls.others.some((control) =>
      showsColumnControl(control, {
        compact: true,
        optionsOnly: false,
        modelIsUnavailable: visibility.modelIsUnavailable,
      }),
    ) ||
    fastToggle !== null ||
    binaryFastSpeedSelect(speedSelect) !== null ||
    (visibility.modelIsUnavailable && visibility.descriptors.length > 0)
  );
}

/** A separate reasoning menu, with the canvas's Fast mode section below the levels. */
export function ComposerReasoningPicker(props: {
  traits: TraitsSelectionInput;
  effortDisplay: EffortDisplay;
  size: ComposerControlSize;
  disabled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useComposerMenuState(props.disabled);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const display = describeComposerEffort(props.traits, props.effortDisplay, props.size, messages);
  if (!display.suffix) return null;
  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        const target = takeOpenTarget(triggerRef.current);
        if (isOpen && target === "effort") {
          const popupId = triggerRef.current?.getAttribute("aria-controls");
          if (popupId)
            document
              .getElementById(popupId)
              ?.querySelector<HTMLElement>('[aria-checked="true"]')
              ?.focus({ preventScroll: true });
        }
      }}
    >
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <ComposerControl
                ref={triggerRef}
                size={props.size}
                disabled={props.disabled}
                aria-label={gt`Reasoning: ${{ detail: display.detail ?? gt({ context: "heading for model options" })`Options` }}`}
                data-composer-shortcut="composer.effort"
              />
            }
          />
        }
        label={display.detail}
        side="top"
      >
        {display.suffix}
      </SharedTooltipTrigger>
      <MenuPopup side="top" align="end" width="wide" {...composerFloatingLayerProps}>
        <TraitsMenuContent {...props.traits} reasoningOnly />
      </MenuPopup>
    </Menu>
  );
}

const COLUMN_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-label text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64";
const COLUMN_LABEL = "px-2 pt-1.5 pb-1 text-muted-foreground text-meta";

const SEGMENTED_GROUP_CLASS =
  "flex max-w-full flex-wrap items-center gap-0.5 rounded-composer-pill p-px surface-well";
const SEGMENTED_KEY_CLASS =
  "h-6 min-w-0 max-w-32 shrink-0 rounded-item px-2.5 transition-colors motion-reduce:transition-none data-checked:surface-raised data-checked:text-foreground data-pressed:surface-raised data-pressed:text-foreground forced-colors:data-checked:outline-2 forced-colors:data-checked:outline-solid forced-colors:data-checked:-outline-offset-2 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:data-checked:focus-visible:outline-4 forced-colors:data-checked:focus-visible:outline-double forced-colors:data-checked:focus-visible:-outline-offset-4";
const COMPACT_OPTION_ROW = cn(COLUMN_ROW, "h-auto min-h-8 py-1");
const STRIP_GROUP_CLASS = "grid w-full gap-0.5 rounded-card-inner p-0.75 surface-well";
const STRIP_KEY_CLASS =
  "h-7 [@media(max-height:20rem)]:h-6 w-full min-w-0 justify-center rounded-md px-1 text-caption @max-[20rem]/strip:px-0.5 text-muted-foreground transition-colors motion-reduce:transition-none hover:text-foreground data-checked:surface-raised data-checked:text-foreground data-checked:ring-1 data-checked:ring-inset data-checked:ring-primary/35 data-checked:shadow-sm";
/** Up to six levels share one row; more split into two rows of up to four, never a lone straggler. */
const STRIP_COLUMNS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-3 @[20rem]/strip:grid-cols-5",
  6: "grid-cols-3 @[21rem]/strip:grid-cols-6 @[21rem]/strip:gap-0 @[21rem]/strip:*:px-0 @[21rem]/strip:*:text-micro",
  7: "grid-cols-4",
  8: "grid-cols-4",
};
/** Sustained reasoning: the compact footer offers it as a toggle beside Ultracode, not a level. */
const PERSISTENT_EFFORT_ID = "persistent";

function focusEffortRow(row: HTMLElement) {
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Left and Right stay inside one segmented group; Home and End land on its edges. */
function moveWithinSegmentedGroup(event: KeyboardEvent<HTMLElement>) {
  if (
    event.key !== "ArrowLeft" &&
    event.key !== "ArrowRight" &&
    event.key !== "Home" &&
    event.key !== "End"
  )
    return;
  if (!(event.target instanceof Element)) return;
  const group = event.target.closest("[data-segmented-choice-group]");
  if (!group || !event.currentTarget.contains(group)) return;
  const rows = Array.from(
    group.querySelectorAll<HTMLElement>("[data-segmented-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  if (index < 0) return;
  const next =
    event.key === "Home"
      ? rows[0]
      : event.key === "End"
        ? rows.at(-1)
        : rows[(index + (event.key === "ArrowRight" ? 1 : -1) + rows.length) % rows.length];
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  focusEffortRow(next);
}

function ColumnRow(props: {
  label: string;
  /** Shown on hover; the row is too narrow to print it under the label. */
  description?: string | undefined;
  selected: boolean;
  /** The column's one tab stop: the selected level, else the first when none shows as selected. */
  tabStop: boolean;
  isDefault?: boolean | undefined;
  disabled?: boolean;
  onPick: () => void;
}) {
  const gt = useGT();
  const picker = use(DockedPickerContext);
  const compact = picker.compact === true;
  const defaultLabel = gt({ context: "marks the default option" })`Default`;
  const rowProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.selected,
    disabled: props.disabled,
    "data-effort-row": true,
    // Focus lands on a level after a model pick, and a typed letter finds one by its label.
    "data-effort-level": props.label,
    // Up and Down move between rows.
    tabIndex: props.tabStop ? 0 : -1,
    className: compact ? STRIP_KEY_CLASS : COLUMN_ROW,
    onClick: props.onPick,
    ...(compact
      ? {
          "aria-label": props.isDefault ? `${props.label}, ${defaultLabel}` : undefined,
          "data-checked": props.selected || undefined,
          "data-segmented-row": true,
        }
      : {}),
  } as const;

  if (compact) {
    const content = <span className="min-w-0 truncate">{props.label}</span>;
    const button = (
      <ComposerControl size="xs" {...rowProps}>
        {content}
      </ComposerControl>
    );
    const tooltip = [props.description, props.isDefault ? defaultLabel : null]
      .filter(Boolean)
      .join("\n");
    if (!tooltip) return button;
    return (
      <SharedTooltipTrigger render={button} label={tooltip} side="top" className="max-w-56">
        {content}
      </SharedTooltipTrigger>
    );
  }

  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.selected ? (
        <>
          {props.isDefault ? <span className="sr-only">{defaultLabel}</span> : null}
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </>
      ) : props.isDefault ? (
        <span className="text-muted-foreground/70 text-meta">{defaultLabel}</span>
      ) : null}
    </>
  );
  if (!props.description) return <button {...rowProps}>{content}</button>;
  return (
    <SharedTooltipTrigger
      render={<button {...rowProps} />}
      label={props.description}
      side="right"
      className="max-w-56"
    >
      {content}
    </SharedTooltipTrigger>
  );
}

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  moveWithinSegmentedGroup(event);
  if (event.defaultPrevented) return;
  const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === "" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  // An option's side menu is a React child here, but it moves through its own items.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()),
      );
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  focusEffortRow(next);
}

function CompactToggleKey(props: {
  label: string;
  pressed: boolean;
  tabStop: boolean;
  icon?: ReactNode;
  /** Shows only the icon; the label becomes its accessible name and tooltip. */
  iconOnly?: boolean;
  disabled?: boolean;
  fast?: boolean;
  onToggle: () => void;
}) {
  const key = (
    <ComposerControl
      size="xs"
      type="button"
      aria-pressed={props.pressed}
      aria-label={props.iconOnly ? props.label : undefined}
      data-pressed={props.pressed || undefined}
      data-segmented-row
      data-effort-row
      data-effort-level={props.label}
      {...(props.fast ? { "data-fast-key": true } : {})}
      disabled={props.disabled}
      tabIndex={props.tabStop ? 0 : -1}
      className={cn(
        SEGMENTED_KEY_CLASS,
        // surface-raised owns box-shadow, so the on state draws an outline.
        "data-pressed:outline-solid data-pressed:outline-1 data-pressed:-outline-offset-1 data-pressed:outline-primary/50 data-pressed:[&_svg]:text-primary",
        props.iconOnly && "px-2 data-pressed:[&_svg]:fill-current",
      )}
      onClick={props.onToggle}
    >
      {props.icon}
      {props.iconOnly ? null : <span className="min-w-0 truncate">{props.label}</span>}
    </ComposerControl>
  );
  return (
    <span className={SEGMENTED_GROUP_CLASS}>
      {props.iconOnly ? <SharedTooltipTrigger render={key} label={props.label} side="top" /> : key}
    </span>
  );
}

function FastToggleKey(props: {
  descriptor: BooleanDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const gt = useGT();
  const pressed = props.descriptor.currentValue === true;
  return (
    <CompactToggleKey
      label={gt({ context: "model speed tier" })`Fast`}
      pressed={pressed}
      tabStop={props.tabStop}
      iconOnly
      fast
      icon={<ZapIcon aria-hidden="true" className="size-3" />}
      onToggle={() => props.traits.changeBoolean(props.descriptor.id, !pressed)}
    />
  );
}

function ServiceTierFastKey(props: {
  descriptor: SelectDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const control = binaryFastSpeedSelect(props.descriptor);
  if (!control) return null;
  const pressed = props.traits.selectValue(props.descriptor) === control.fast.id;
  return (
    <CompactToggleKey
      label={control.fast.label}
      pressed={pressed}
      tabStop={props.tabStop}
      iconOnly
      fast
      icon={<ZapIcon aria-hidden="true" className="size-3" />}
      onToggle={() =>
        props.traits.changeSelect(props.descriptor, pressed ? control.standard.id : control.fast.id)
      }
    />
  );
}

function EffortLevels(props: { traits: TraitsSelectionInput; optionsOnly?: boolean }) {
  const traits = useTraitsSelection(props.traits);
  const picker = use(DockedPickerContext);
  const compact = picker.compact === true;
  const { effort: reasoning, others: allOthers } = columnControls(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  const others = allOthers.filter((control) =>
    showsColumnControl(control, {
      compact,
      optionsOnly: props.optionsOnly === true,
      modelIsUnavailable: traits.modelIsUnavailable,
    }),
  );
  const reasoningControl = props.optionsOnly ? null : reasoning;
  const effort =
    reasoningControl && (!compact || controlHasChoices(reasoningControl)) ? reasoningControl : null;
  if (traits.modelIsUnavailable) {
    const rows = traits.descriptors.filter(
      (descriptor) =>
        !hidesQuietColumnControl(descriptor.id, {
          compact,
          optionsOnly: props.optionsOnly === true,
        }) &&
        (!props.optionsOnly || others.some((control) => control.descriptor.id === descriptor.id)),
    );
    if (rows.length === 0) return null;
    if (compact) {
      return (
        <div className="grid gap-1">
          {rows.map((descriptor) => {
            const value = traits.currentLabel(descriptor);
            return value ? (
              <div key={descriptor.id} className="flex min-w-0 items-baseline gap-2 px-1 text-meta">
                <span className="shrink-0 text-strong-foreground">{descriptor.label}</span>
                <span className="min-w-0 flex-1 truncate text-right text-foreground">{value}</span>
              </div>
            ) : null;
          })}
        </div>
      );
    }
    return (
      <>
        {rows.map((descriptor) => {
          const value = traits.currentLabel(descriptor);
          return value ? (
            <div key={descriptor.id}>
              <div className={COLUMN_LABEL}>{descriptor.label}</div>
              <div className="px-2 pb-1.5 text-muted-foreground/80 text-meta">{value}</div>
            </div>
          ) : null;
        })}
      </>
    );
  }
  if (!effort && others.length === 0) {
    return compact ? null : <NoEffortRow />;
  }
  // Ultrathink in the prompt locks the levels; the first option then holds the tab stop.
  const locked =
    effort?.descriptor.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;

  if (compact) {
    return (
      <>
        {effort ? <EffortRows control={effort} traits={traits} locked={locked} /> : null}
        {others.length > 0 ? (
          <div
            className={cn(
              "flex flex-col gap-0.5",
              effort && "mt-0.5 border-t border-border/70 pt-1",
            )}
          >
            {others.map((control, index) =>
              control.kind === "boolean" ? (
                <OptionSwitchRow
                  key={control.descriptor.id}
                  descriptor={control.descriptor}
                  traits={traits}
                  tabStop={(!effort || locked) && index === 0}
                />
              ) : (
                <OptionMenuRow
                  key={control.descriptor.id}
                  descriptor={control.descriptor}
                  traits={traits}
                  tabStop={(!effort || locked) && index === 0}
                />
              ),
            )}
          </div>
        ) : null}
      </>
    );
  }

  const quiet = others.filter((control) => QUIET_COLUMN_OPTION_IDS.has(control.descriptor.id));
  const listed = others.filter((control) => !quiet.includes(control));
  return (
    <>
      {effort ? <EffortRows control={effort} traits={traits} locked={locked} /> : null}
      {listed.length > 0 ? (
        <div
          className={cn("flex flex-col gap-0.5", effort && "mt-1 border-t border-border/70 pt-1")}
        >
          {listed.map((control, index) =>
            control.kind === "boolean" ? (
              <OptionSwitchRow
                key={control.descriptor.id}
                descriptor={control.descriptor}
                traits={traits}
                tabStop={(!effort || locked) && index === 0}
              />
            ) : (
              <OptionMenuRow
                key={control.descriptor.id}
                descriptor={control.descriptor}
                traits={traits}
                tabStop={(!effort || locked) && index === 0}
              />
            ),
          )}
        </div>
      ) : null}
      {quiet.length > 0 ? (
        <div className="mt-auto flex flex-col pt-2">
          {quiet.map((control, index) =>
            control.kind === "select" ? (
              <OptionMenuRow
                key={control.descriptor.id}
                descriptor={control.descriptor}
                traits={traits}
                tabStop={!effort && listed.length === 0 && index === 0}
                quiet
              />
            ) : null,
          )}
        </div>
      ) : null}
    </>
  );
}

type TraitsSelection = ReturnType<typeof useTraitsSelection>;

function EffortRows(props: { control: ColumnControl; traits: TraitsSelection; locked: boolean }) {
  const gt = useGT();
  const messages = useMessages();
  const picker = use(DockedPickerContext);
  const compact = picker.compact === true;
  const { control, traits } = props;
  const { descriptor } = control;
  if (control.kind === "boolean") {
    const pressed = control.descriptor.currentValue === true;
    if (compact) {
      return (
        <CompactToggleKey
          label={descriptor.label}
          pressed={pressed}
          tabStop
          onToggle={() => traits.changeBoolean(descriptor.id, !pressed)}
        />
      );
    }
    return (
      <div role="radiogroup" aria-label={descriptor.label} className="flex flex-col gap-0.5">
        {([true, false] as const).map((value) => (
          <ColumnRow
            key={String(value)}
            label={
              value ? gt({ context: "option state" })`On` : gt({ context: "option state" })`Off`
            }
            selected={(control.descriptor.currentValue === true) === value}
            tabStop={(control.descriptor.currentValue === true) === value}
            onPick={() => traits.changeBoolean(descriptor.id, value)}
          />
        ))}
      </div>
    );
  }
  const { locked } = props;
  const value = traits.selectValue(control.descriptor);
  const choices = selectableProviderOptionChoices(control.descriptor).filter(
    (option) => !compact || option.id !== PERSISTENT_EFFORT_ID,
  );
  // An "Ultrathink:" prefix selects a level the picker does not offer, and Persistent lives in the
  // compact footer; either way no level shows as selected.
  const shown = choices.some((option) => option.id === value);
  const rows = choices.map((option, index) => (
    <ColumnRow
      key={option.id}
      label={option.label}
      selected={option.id === value}
      tabStop={
        compact
          ? !locked && (shown ? option.id === value : index === 0)
          : shown
            ? option.id === value
            : index === 0
      }
      description={option.description}
      isDefault={option.isDefault}
      disabled={locked}
      onPick={() => traits.changeSelect(control.descriptor, option.id)}
    />
  ));
  if (compact) {
    return (
      <div className="@container/strip w-full">
        {locked ? (
          <div className="mb-1 max-w-full text-strong-foreground text-meta">
            {messages(ULTRATHINK_IN_BODY_NOTE)}
          </div>
        ) : null}
        <div
          role="radiogroup"
          aria-label={descriptor.label}
          data-segmented-choice-group
          className={cn(STRIP_GROUP_CLASS, STRIP_COLUMNS[choices.length] ?? "grid-cols-4")}
        >
          {rows}
        </div>
      </div>
    );
  }
  return (
    <div role="radiogroup" aria-label={descriptor.label} className="flex flex-col gap-0.5">
      {locked ? (
        <div className="px-2 pb-1.5 text-muted-foreground/80 text-meta">
          {messages(ULTRATHINK_IN_BODY_NOTE)}
        </div>
      ) : null}
      {rows}
    </div>
  );
}

const OPTION_ROW = cn(COLUMN_ROW, "h-auto py-1");

/** An option's name next to its current value in the compact deck, or over it in the column. */
function OptionRowText(props: { label: string; value: string; quiet?: boolean }) {
  const picker = use(DockedPickerContext);
  if (picker.compact || props.quiet) {
    return (
      <span className={cn("flex min-w-0 flex-1 items-center", props.quiet ? "gap-2" : "gap-3")}>
        <span className={cn("min-w-0 truncate", props.quiet ? "shrink-0" : "flex-1")}>
          {props.label}
        </span>
        <span
          className={cn(
            "truncate text-right",
            props.quiet
              ? "ms-auto min-w-0 text-muted-foreground text-caption"
              : "max-w-28 text-strong-foreground text-meta",
          )}
        >
          {props.value}
        </span>
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-muted-foreground text-meta">{props.label}</span>
      <span className="truncate">{props.value}</span>
    </span>
  );
}

/**
 * One select besides reasoning, such as an agent's session mode. It names the current choice and
 * opens the rest beside the column, so any number of options leaves the levels in place.
 */
function OptionMenuRow(props: {
  descriptor: SelectDescriptor;
  traits: TraitsSelection;
  /** Holds the column's tab stop when the model has no levels. */
  tabStop: boolean;
  /** One muted line at the column's foot, for a rarely changed option. */
  quiet?: boolean;
}) {
  const gt = useGT();
  const picker = use(DockedPickerContext);
  const { descriptor, traits } = props;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const choices = selectableProviderOptionChoices(descriptor);
  const value = traits.selectValue(descriptor);
  const current = choices.find((choice) => choice.id === value)?.label ?? "";
  return (
    <Menu
      open={open}
      // A modal menu would cover the picker, so the next click there would only close it.
      modal={false}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const checked = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        );
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
      }}
    >
      {/* No hover opening: an opened menu takes focus, which would steal typing from search. */}
      <MenuTrigger
        render={
          <ComposerControl
            size="xs"
            ref={triggerRef}
            type="button"
            data-effort-row
            tabIndex={props.tabStop ? 0 : -1}
            aria-label={`${descriptor.label}: ${current}`}
            className={cn(
              picker.compact ? COMPACT_OPTION_ROW : OPTION_ROW,
              "justify-start whitespace-normal sm:h-auto data-popup-open:bg-foreground/[0.09]",
              props.quiet && "min-h-7 text-muted-foreground text-caption",
            )}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(true);
            }}
          />
        }
      >
        <OptionRowText label={descriptor.label} value={current} quiet={props.quiet === true} />
        <ChevronRightIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </MenuTrigger>
      <MenuPopup
        ref={popupRef}
        side="right"
        align="start"
        sideOffset={6}
        // A full-width column on phones leaves no room beside it, so fall below or above.
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        className="max-w-72"
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
        onBlur={(event) => {
          // Base UI skips focus-out dismissal when a shortcut moves focus programmatically.
          // Check the positioner, not the popup, so Tab through its focus guards still works.
          const container = event.currentTarget.parentElement ?? event.currentTarget;
          if (
            event.relatedTarget instanceof Node &&
            !container.contains(event.relatedTarget) &&
            !triggerRef.current?.contains(event.relatedTarget)
          ) {
            setOpen(false);
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }}
      >
        <MenuRadioGroup
          aria-label={descriptor.label}
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) traits.changeSelect(descriptor, next);
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{choice.label}</span>
                  {choice.description ? (
                    <span className="line-clamp-2 text-muted-foreground text-meta">
                      {choice.description}
                    </span>
                  ) : null}
                </span>
                {choice.isDefault ? (
                  <span className="text-muted-foreground/70 text-meta">
                    {gt({ context: "marks the default option" })`Default`}
                  </span>
                ) : null}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** A two-state option toggles in place; a menu would add a click for nothing. */
function OptionSwitchRow(props: {
  descriptor: BooleanDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const gt = useGT();
  const picker = use(DockedPickerContext);
  const { descriptor, traits } = props;
  const checked = descriptor.currentValue === true;
  return (
    <label
      className={cn(
        picker.compact ? COMPACT_OPTION_ROW : OPTION_ROW,
        "has-focus-visible:bg-foreground/[0.09]",
      )}
    >
      <OptionRowText
        label={descriptor.label}
        value={checked ? gt({ context: "option state" })`On` : gt({ context: "option state" })`Off`}
      />
      <Switch
        size="sm"
        checked={checked}
        onCheckedChange={(next) => traits.changeBoolean(descriptor.id, next)}
        aria-label={descriptor.label}
        data-effort-row
        tabIndex={props.tabStop ? 0 : -1}
      />
    </label>
  );
}

function NoEffortRow() {
  return (
    <div className="flex h-8 items-center px-2 text-muted-foreground text-label">
      <T>No effort levels</T>
    </div>
  );
}

/** The model picker's effort column or compact lower deck: levels and other model options. */
export function ComposerEffortColumn(props: {
  traits: TraitsSelectionInput | null;
  optionsOnly?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const picker = use(DockedPickerContext);
  const visibility = props.traits
    ? getTraitsSectionVisibility({ ...props.traits, resolve: messages })
    : null;
  const controls =
    props.traits && visibility
      ? columnControls(visibility.selectDescriptors, visibility.booleanDescriptors)
      : null;

  if (!picker.compact) {
    return (
      <>
        {/* Matches the search row's box, so one rule runs across the top of the popup. */}
        <div className="shrink-0 px-3 pt-2.5">
          <div className="flex h-8.25 -translate-y-px items-center gap-2 border-b border-border/70 pb-1.5 text-label">
            <span className="text-muted-foreground">
              {props.optionsOnly
                ? gt({ context: "heading for model options" })`Options`
                : (controls?.effort?.descriptor.label ??
                  (controls?.others.length
                    ? gt({ context: "heading for model options" })`Options`
                    : gt({ context: "heading for reasoning effort levels" })`Effort`))}
            </span>
            <span className="ms-auto min-w-0 truncate text-muted-foreground text-meta">
              {picker.modelLabel}
            </span>
          </div>
        </div>
        {/* pt-2.5 puts the first level on the same line as the first model. */}
        <div
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5"
          // Capture, so Up and Down on an option row move rows instead of opening its menu.
          onKeyDownCapture={moveBetweenRows}
        >
          {props.traits ? (
            <EffortLevels traits={props.traits} optionsOnly={props.optionsOnly === true} />
          ) : (
            <NoEffortRow />
          )}
        </div>
      </>
    );
  }

  const reasoningControl = props.optionsOnly ? null : controls?.effort;
  const effort = reasoningControl && controlHasChoices(reasoningControl) ? reasoningControl : null;
  const compactOthers =
    controls?.others.filter((control) =>
      showsColumnControl(control, {
        compact: true,
        optionsOnly: props.optionsOnly === true,
        modelIsUnavailable: visibility?.modelIsUnavailable === true,
      }),
    ) ?? [];
  const unavailableRows = visibility?.modelIsUnavailable
    ? visibility.descriptors.filter(
        (descriptor) =>
          !hidesQuietColumnControl(descriptor.id, {
            compact: true,
            optionsOnly: props.optionsOnly === true,
          }) &&
          (!props.optionsOnly ||
            compactOthers.some((control) => control.descriptor.id === descriptor.id)),
      )
    : [];
  if (
    !props.traits ||
    !visibility ||
    (!effort && !compactOthers.some(controlHasChoices) && unavailableRows.length === 0)
  ) {
    return null;
  }

  return (
    <>
      <div className="flex shrink-0 items-center px-4 pt-2.5 [@media(max-height:20rem)]:hidden">
        <span
          data-model-picker-caption
          className="min-w-0 flex-1 truncate text-foreground text-caption"
        >
          {picker.modelLabel}
        </span>
      </div>
      <div
        className="flex shrink-0 flex-col gap-1.5 px-4 pt-1.5 pb-3 [@media(max-height:20rem)]:px-3 [@media(max-height:20rem)]:pt-1 [@media(max-height:20rem)]:pb-1.5"
        // Capture, so Up and Down on an option row move rows instead of opening its menu.
        onKeyDownCapture={moveBetweenRows}
      >
        <EffortLevels traits={props.traits} optionsOnly={props.optionsOnly === true} />
      </div>
    </>
  );
}

function FooterRadioKey(props: {
  label: string;
  selected: boolean;
  tabStop: boolean;
  fast?: boolean;
  description?: string | undefined;
  onPick: () => void;
}) {
  const button = (
    <ComposerControl
      size="xs"
      type="button"
      role="radio"
      aria-checked={props.selected}
      data-checked={props.selected || undefined}
      data-segmented-row
      tabIndex={props.tabStop ? 0 : -1}
      className={SEGMENTED_KEY_CLASS}
      onClick={props.onPick}
    >
      {props.fast ? (
        <ZapIcon aria-hidden="true" className="size-3" data-composer-control-icon />
      ) : null}
      <span className="min-w-0 truncate">{props.label}</span>
    </ComposerControl>
  );
  if (!props.description) return button;
  return (
    <SharedTooltipTrigger
      render={button}
      label={props.description}
      side="top"
      className="max-w-56"
    />
  );
}

function SpeedControl(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const { speedSelect } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable || !speedSelect || binaryFastSpeedSelect(speedSelect)) return null;
  const choices = selectableProviderOptionChoices(speedSelect);
  if (choices.length === 0) return null;
  const value = traits.selectValue(speedSelect);
  const shown = choices.some((option) => option.id === value);
  const standard = choices.find(
    (option) => option.id === "standard" || option.id === "default" || option.isDefault,
  );
  return (
    <div
      role="radiogroup"
      aria-label={speedSelect.label}
      data-segmented-choice-group
      className={SEGMENTED_GROUP_CLASS}
      onKeyDown={moveWithinSegmentedGroup}
    >
      {choices.map((option, index) => (
        <FooterRadioKey
          key={option.id}
          label={option.label}
          selected={option.id === value}
          tabStop={shown ? option.id === value : index === 0}
          fast={standard !== undefined && option !== standard}
          description={option.description}
          onPick={() => traits.changeSelect(speedSelect, option.id)}
        />
      ))}
    </div>
  );
}

function UltracodeControl(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const { ultracodeToggle } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable || !ultracodeToggle) return null;
  const pressed = ultracodeToggle.currentValue === true;
  return (
    <span className={SEGMENTED_GROUP_CLASS}>
      <ComposerControl
        size="xs"
        type="button"
        aria-pressed={pressed}
        data-pressed={pressed || undefined}
        data-segmented-row
        className={SEGMENTED_KEY_CLASS}
        onClick={() => traits.changeBoolean(ultracodeToggle.id, !pressed)}
      >
        <WorkflowIcon aria-hidden="true" className="size-3" />
        <span className="min-w-0 truncate">{ultracodeToggle.label}</span>
      </ComposerControl>
    </span>
  );
}

/** Permissions change rarely, so the footer names the mode and nests the choice in a menu. */
function PermissionsMenu(props: {
  runtimeMode: RuntimeMode;
  options: ReadonlyArray<RuntimeModeOption>;
  onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const picker = use(DockedPickerContext);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = props.options.find((option) => option.mode === props.runtimeMode);
  if (!current) return null;
  const CurrentIcon = current.icon;
  return (
    <Menu
      // Any pick, even the current mode, ends the job; a change also hands focus to the prompt.
      onOpenChange={(open, details) => {
        if (!open && details.reason === "item-press") picker.close?.();
      }}
      onOpenChangeComplete={(open) => focusRequestedPermission(open, triggerRef.current)}
    >
      <MenuTrigger
        render={
          <ComposerControl
            size="xs"
            ref={triggerRef}
            type="button"
            data-composer-permissions-trigger
            aria-label={gt`Permissions: ${{ mode: current.label }}`}
            className="ms-auto h-7 min-w-0 max-w-full text-strong-foreground data-popup-open:surface-ghost-hover data-popup-open:text-foreground"
          />
        }
      >
        <CurrentIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{current.label}</span>
        <ChevronUpIcon aria-hidden="true" className="size-3 shrink-0" />
      </MenuTrigger>
      <MenuPopup side="top" align="end" {...composerFloatingLayerProps}>
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.options}
          onRuntimeModeChange={props.onChange}
        />
      </MenuPopup>
    </Menu>
  );
}

/** Fast as one on/off key in the compact footer, so it never crowds the effort strip. */
function CompactFastKey(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  if (traits.modelIsUnavailable) return null;
  const { fastToggle, speedSelect } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  if (fastToggle) return <FastToggleKey descriptor={fastToggle} traits={traits} tabStop />;
  const fastSelect = binaryFastSpeedSelect(speedSelect);
  return fastSelect ? (
    <ServiceTierFastKey descriptor={fastSelect.descriptor} traits={traits} tabStop />
  ) : null;
}

/**
 * Persistent is an exclusive effort level shown as an on/off key. Off returns to the level picked
 * before it in this popup, else the model's default level.
 */
function CompactPersistentKey(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const levelBefore = useRef(new Map<string, string>());
  if (traits.modelIsUnavailable) return null;
  const { effort } = columnControls(traits.selectDescriptors, traits.booleanDescriptors);
  if (effort?.kind !== "select") return null;
  const { descriptor } = effort;
  const choices = selectableProviderOptionChoices(descriptor);
  const persistent = choices.find((choice) => choice.id === PERSISTENT_EFFORT_ID);
  const levels = choices.filter((choice) => choice !== persistent);
  if (!persistent || levels.length === 0) return null;
  const selectionKey = `${props.traits.instanceId}:${props.traits.model}`;
  const value = traits.selectValue(descriptor);
  const pressed = value === persistent.id;
  const locked =
    descriptor.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;
  return (
    <CompactToggleKey
      label={persistent.label.charAt(0).toLocaleUpperCase() + persistent.label.slice(1)}
      pressed={pressed}
      tabStop={!locked}
      disabled={locked}
      icon={<InfinityIcon aria-hidden="true" className="size-3" />}
      onToggle={() => {
        if (!pressed) {
          if (value && levels.some((level) => level.id === value)) {
            levelBefore.current.set(selectionKey, value);
          }
          traits.changeSelect(descriptor, persistent.id);
          return;
        }
        const before = levelBefore.current.get(selectionKey);
        const next =
          levels.find((level) => level.id === before) ??
          levels.find((level) => level.isDefault) ??
          levels[0]!;
        traits.changeSelect(descriptor, next.id);
      }}
    />
  );
}

/** The model picker's footer: speed and Ultracode stay one click away, permissions one menu deeper. */
export function ComposerPickerFooter(props: {
  traits: TraitsSelectionInput | null;
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const picker = use(DockedPickerContext);
  const permissions = (
    <PermissionsMenu
      runtimeMode={props.runtimeMode}
      options={props.runtimeModeOptions}
      onChange={props.onRuntimeModeChange}
    />
  );
  if (picker.compact) {
    // One line: permissions truncate first, then speed keys scroll rather than wrap.
    return (
      <div
        data-model-picker-footer
        className="flex items-center gap-1.5 border-t border-border/70 px-2.5 py-2 [@media(max-height:20rem)]:py-1 [&_[data-composer-permissions-trigger]]:text-foreground"
      >
        {props.traits ? (
          <div className="flex min-w-0 shrink items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:max-w-none [&>*]:shrink-0">
            <CompactFastKey traits={props.traits} />
            <SpeedControl traits={props.traits} />
            <UltracodeControl traits={props.traits} />
            <CompactPersistentKey traits={props.traits} />
          </div>
        ) : null}
        <div className="ms-auto flex min-w-16 shrink-[20] justify-end">{permissions}</div>
      </div>
    );
  }
  return (
    <div
      data-model-picker-footer
      className="flex flex-wrap items-center gap-1.5 border-t border-border/70 px-3 py-2"
    >
      {props.traits ? <SpeedControl traits={props.traits} /> : null}
      {props.traits ? <UltracodeControl traits={props.traits} /> : null}
      {permissions}
    </div>
  );
}
