import { ComposerSurface } from "./ComposerSurface";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { msg, useGT, useMessages } from "gt-react";
import { CircleAlertIcon, MicIcon, XIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import {
  COMPOSER_PILL_SLOT_BUTTON_ACTIVE_CLASS_NAME,
  COMPOSER_PILL_SLOT_BUTTON_CLASS_NAME,
  COMPOSER_PILL_SLOT_BUTTON_UNAVAILABLE_CLASS_NAME,
} from "./ComposerPrimaryActions";
import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceLevelLine } from "./VoiceLevelLine";
import { VoiceInputPill } from "./VoiceInputPill";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { m, type MessageResolver } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  SILENT_LEVEL_HISTORY,
  useRetainedVoiceInputSession,
  useVoiceInputSessionActivity,
} from "~/speech/voiceInputSession";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type DownloadProgress = { downloaded: number; total: number } | null;

const keepFocus = (event: PointerEvent) => event.preventDefault();

/** One short status line per phase; also mirrored into the preview annotation editor. */
export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: DownloadProgress,
  resolve: MessageResolver = m,
): { status: string | null; active: boolean } {
  switch (state.phase) {
    case "idle":
      return { status: null, active: false };
    case "error":
      return { status: state.error ?? resolve(msg("Voice input failed")), active: false };
    case "preparing":
      return {
        status: progress
          ? resolve(
              msg`Downloading model ${{
                percent: speechModelDownloadPercent(
                  progress.downloaded,
                  Math.max(1, progress.total),
                ),
              }}%`,
            )
          : resolve(msg("Startingâ€¦")),
        active: true,
      };
    case "recording":
      return {
        status: resolve(msg({ context: "voice input status" })`Recording`),
        active: true,
      };
    case "transcribing":
      return { status: resolve(msg("Transcribingâ€¦")), active: true };
    case "post-processing":
      return { status: resolve(msg("Cleaning upâ€¦")), active: true };
  }
}

/** The recording-stop square, the same shape as the composer's Interrupt glyph. */
export function StopGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      className="size-3 text-destructive"
    >
      <rect x="2" y="2" width="8" height="8" rx="1.5" />
    </svg>
  );
}

// Each bar reads the level a sample apart, so the three never move in lockstep, and the
// middle bar reaches highest so loud speech reads as a wave rather than a flat block.
const SPEECH_BAR_SAMPLE_OFFSETS = [1, 0, 2] as const;
const SPEECH_BAR_GAINS = [0.7, 1, 0.85] as const;
const SPEECH_BAR_RESTING_SCALE = 0.25;
const SPEECH_BAR_STATIC_SCALE = 0.6;

function formatElapsed(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function SpeechRecordingElapsed(props: {
  readonly recordingStartedAt?: number | null | undefined;
  readonly recordingLimitSeconds?: number | undefined;
}) {
  const [elapsedSeconds, setElapsedSeconds] = useState(() =>
    props.recordingStartedAt
      ? Math.max(0, Math.floor((Date.now() - props.recordingStartedAt) / 1_000))
      : 0,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the elapsed recording clock
  useEffect(() => {
    const startedAt = props.recordingStartedAt ?? Date.now();
    const timer = window.setInterval(
      () => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000)),
      250,
    );
    return () => window.clearInterval(timer);
  }, [props.recordingStartedAt]);
  return (
    <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
      {formatElapsed(elapsedSeconds)}
      {props.recordingLimitSeconds === undefined
        ? null
        : ` / ${formatElapsed(props.recordingLimitSeconds)}`}
    </span>
  );
}

/** The mic glyph while recording: three bars whose heights follow the microphone level. */
function ComposerSpeechBars(props: { level: number; inPill: boolean }) {
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const historyRef = useRef([0, 0, 0]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes microphone levels to the bar transforms; mounted only while recording
  useEffect(() => {
    const history = historyRef.current;
    history.copyWithin(0, 1);
    history[2] = props.level;
    barsRef.current.forEach((bar, index) => {
      if (!bar) return;
      const value = Math.min(1, history[2 - SPEECH_BAR_SAMPLE_OFFSETS[index]!] ?? 0);
      // The curve spreads the loud end, where speech levels bunch up.
      const scale = prefersReducedMotion
        ? SPEECH_BAR_STATIC_SCALE
        : SPEECH_BAR_RESTING_SCALE +
          (1 - SPEECH_BAR_RESTING_SCALE) * value ** 1.5 * SPEECH_BAR_GAINS[index]!;
      bar.style.transform = `scaleY(${scale})`;
    });
  }, [prefersReducedMotion, props.level]);

  return (
    <span
      aria-hidden
      className={cn(
        "flex items-center justify-center gap-0.5 text-foreground",
        props.inPill ? "size-3.5" : "size-4",
      )}
    >
      {SPEECH_BAR_SAMPLE_OFFSETS.map((offset, index) => (
        <span
          key={offset}
          ref={(bar) => {
            barsRef.current[index] = bar;
          }}
          className="h-full w-0.5 origin-center rounded-full bg-current transition-transform duration-100 ease-out motion-reduce:transition-none"
          style={{
            transform: `scaleY(${prefersReducedMotion ? SPEECH_BAR_STATIC_SCALE : SPEECH_BAR_RESTING_SCALE})`,
          }}
        />
      ))}
    </span>
  );
}

/**
 * The one dictation control. Its own glyph and tone show the phase: mic, spinner, level bars,
 * or an alert. Clicking it starts, finishes, skips cleanup or retries; Esc and its context menu
 * cancel or dismiss. In the send pill it is one 32px slot; elsewhere a quiet icon button.
 */
export type ComposerSpeechDictation = {
  level: number;
  recordingStartedAt?: number | null | undefined;
  recordingLimitSeconds?: number | undefined;
  onStop(): void;
  onCancel(): void;
  onSkipPostProcessing(): void;
};

type ComposerSpeechButtonProps = {
  inPill?: boolean | undefined;
  state: VoiceInputState;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact" | "round" | undefined;
  /** Set when voice input cannot start here yet: the mic shows dimmed and the tooltip says why. */
  unavailableReason?: string | null | undefined;
  /**
   * Errors, a model download and transcript cleanup report in `ComposerSpeechNotice`, floating
   * beside this control, so the control keeps one size in every state.
   */
  floatingStatus?: boolean | undefined;
  /** A first-use model download in progress: the mic waits as a spinner until it ends. */
  download?: DownloadProgress | undefined;
  dictation: ComposerSpeechDictation;
  onStart(): void;
  /** Called when the pointer or focus reaches the idle mic, so the model loads before a press. */
  onPrewarm?: (() => void) | undefined;
};

export function ComposerSpeechButton(props: ComposerSpeechButtonProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const inPill = props.inPill ?? false;
  const { state, dictation } = props;
  const { phase } = state;

  const download = props.download ?? null;
  const downloading = phase === "idle" && download !== null;
  const unavailable = phase === "idle" && !downloading ? (props.unavailableReason ?? null) : null;
  const floatingError = phase === "error" && props.floatingStatus === true;
  const isError = phase === "error" && !floatingError;
  const isRecording = phase === "recording";
  const isBusy = phase === "preparing" || phase === "transcribing" || downloading;
  const waitsForNotice = phase === "post-processing" && props.floatingStatus === true;
  const isActive = downloading || (phase !== "idle" && phase !== "error");
  const openSettings = isError && state.errorAction === "settings";
  const errorMessage = state.error ?? gt`Voice input failed`;
  const presentationState: VoiceInputState = downloading ? { ...state, phase: "preparing" } : state;
  const downloadStatus = downloading
    ? resolveSpeechPresentation(presentationState, download, messages).status
    : null;

  const label = isRecording
    ? gt`Finish voice input`
    : downloading
      ? (downloadStatus ?? gt`Preparing voice input`)
      : phase === "preparing"
        ? gt`Preparing voice input`
        : phase === "transcribing"
          ? gt`Transcribing`
          : phase === "post-processing"
            ? props.floatingStatus
              ? (resolveSpeechPresentation(state, null, messages).status ?? gt`Cleaning upâ€¦`)
              : gt`Skip post-processing`
            : openSettings
              ? gt`Open voice settings`
              : phase === "error"
                ? state.errorCode === "transcription-failed"
                  ? gt`Retry transcription`
                  : floatingError
                    ? gt`Start voice input`
                    : gt`Record again`
                : gt`Start voice input`;
  const showsShortcut =
    ((phase === "idle" && !downloading) || floatingError || isRecording) && !unavailable;
  const cancelLabel = phase === "error" ? gt`Dismiss voice input error` : gt`Cancel voice input`;

  const showsMic = (phase === "idle" && !downloading) || floatingError;
  const glyph = isRecording ? (
    <ComposerSpeechBars level={dictation.level} inPill={inPill} />
  ) : isError ? (
    <CircleAlertIcon
      aria-hidden
      className={cn("text-destructive-foreground", inPill ? "size-3.5" : "size-4")}
    />
  ) : showsMic ? (
    <MicIcon
      aria-hidden
      className={cn(
        "text-composer-icon",
        inPill ? "size-3.5" : props.size === "round" && "size-4.25",
      )}
    />
  ) : (
    // The spinner draws in currentColor, so the wrapper gives it the mic glyph's colour.
    <span aria-hidden className="flex text-composer-icon">
      <Spinner size={inPill ? "sm" : "md"} />
    </span>
  );
  const accessibilityProps = unavailable
    ? ({ "aria-disabled": true, "aria-label": unavailable } as const)
    : isBusy || waitsForNotice
      ? ({ "aria-disabled": true, "aria-busy": true, "aria-label": label } as const)
      : { "aria-label": label };
  const onClick = () => {
    if (isRecording) dictation.onStop();
    else if (phase === "post-processing" && !props.floatingStatus) dictation.onSkipPostProcessing();
    else if (openSettings) {
      dictation.onCancel();
      void navigate({ to: "/settings/voice" });
    } else if (
      ((phase === "idle" && !downloading) || phase === "error") &&
      !props.disabled &&
      !unavailable
    ) {
      props.onStart();
    }
  };
  // Right-click or long-press reaches cancel without a second button in the pill.
  const onContextMenu = async (event: MouseEvent) => {
    if (phase === "idle") return;
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const clicked = await api.contextMenu.show(
      [
        ...(isRecording ? ([{ id: "finish", label: gt`Finish voice input` }] as const) : []),
        { id: "cancel", label: cancelLabel },
      ] as const,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (clicked === "finish") dictation.onStop();
    else if (clicked === "cancel") dictation.onCancel();
  };
  const disabled =
    ((phase === "idle" || phase === "error") && props.disabled) || isBusy || waitsForNotice;
  // Focus on the mic itself keeps Esc meaningful wherever it sits, even without a window shortcut.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || phase === "idle") return;
    event.preventDefault();
    event.stopPropagation();
    dictation.onCancel();
  };

  return (
    <>
      <SharedTooltipTrigger
        render={
          inPill ? (
            <button
              type="button"
              {...accessibilityProps}
              aria-pressed={isActive}
              data-voice-phase={phase}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPointerEnter={phase === "idle" ? props.onPrewarm : undefined}
              onFocus={phase === "idle" ? props.onPrewarm : undefined}
              onClick={onClick}
              onContextMenu={(event) => void onContextMenu(event)}
              onKeyDown={onKeyDown}
              className={
                unavailable
                  ? COMPOSER_PILL_SLOT_BUTTON_UNAVAILABLE_CLASS_NAME
                  : isActive
                    ? COMPOSER_PILL_SLOT_BUTTON_ACTIVE_CLASS_NAME
                    : COMPOSER_PILL_SLOT_BUTTON_CLASS_NAME
              }
            />
          ) : props.size === "round" ? (
            <ComposerSurface.RoundButton
              tone={isActive ? "soft" : "quiet"}
              {...accessibilityProps}
              aria-pressed={isActive}
              data-voice-phase={phase}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPointerEnter={phase === "idle" ? props.onPrewarm : undefined}
              onFocus={phase === "idle" ? props.onPrewarm : undefined}
              onClick={onClick}
              onContextMenu={(event) => void onContextMenu(event)}
              onKeyDown={onKeyDown}
            />
          ) : (
            <Button
              type="button"
              size={props.size === "compact" ? "icon-xs" : "icon-sm"}
              variant={isActive ? "secondary" : "ghost"}
              {...accessibilityProps}
              aria-pressed={isActive}
              data-voice-phase={phase}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPointerEnter={phase === "idle" ? props.onPrewarm : undefined}
              onFocus={phase === "idle" ? props.onPrewarm : undefined}
              onClick={onClick}
              onContextMenu={(event) => void onContextMenu(event)}
              onKeyDown={onKeyDown}
              className="shrink-0"
            />
          )
        }
        label={
          <>
            {isError ? <div>{errorMessage}</div> : null}
            <div>
              {unavailable ?? label}
              {showsShortcut && props.shortcutLabel ? ` (${props.shortcutLabel})` : ""}
            </div>
            {phase !== "idle" ? (
              <div>{isError ? gt`Dismiss (${{ shortcut: "Esc" }})` : `${cancelLabel} (Esc)`}</div>
            ) : null}
          </>
        }
        side="top"
      >
        {glyph}
      </SharedTooltipTrigger>
      {/* The button's name says what a click does; this says what is happening. */}
      <span role="status" className="sr-only">
        {props.floatingStatus
          ? ""
          : isError
            ? errorMessage
            : isBusy || phase === "post-processing"
              ? resolveSpeechPresentation(presentationState, download, messages).status
              : ""}
      </span>
    </>
  );
}

type SpeechControlsProps = {
  inPill?: boolean | undefined;
  state: VoiceInputState;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact" | "round" | undefined;
  /** Set when voice input cannot start here yet: the mic shows dimmed and the tooltip says why. */
  unavailableReason?: string | null | undefined;
  /**
   * Errors, a model download and transcript cleanup report in `ComposerSpeechNotice`, floating
   * beside this control, so the control keeps one size in every state.
   */
  floatingStatus?: boolean | undefined;
  /** A first-use model download in progress: the mic waits as a spinner until it ends. */
  download?: DownloadProgress | undefined;
  /** The current microphone level when the caller already subscribes to dictation activity. */
  level?: number | undefined;
  recordingStartedAt?: number | null | undefined;
  recordingLimitSeconds?: number | undefined;
  onStart(): void;
  onStop?: (() => void) | undefined;
  /** Called when the pointer or focus reaches the idle mic, so the model loads before a press. */
  onPrewarm?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
  onSkipPostProcessing?: (() => void) | undefined;
  /** KSG callers can keep passing the unified control's callback group. */
  dictation?: ComposerSpeechDictation | undefined;
};

const noop = () => {};

/** Every dictation state for one editor, rendered through KSG's single dictation control. */
export function ComposerSpeechControls(props: SpeechControlsProps) {
  const onStop = props.dictation?.onStop ?? props.onStop ?? noop;
  const onCancel = props.dictation?.onCancel ?? props.onCancel ?? noop;
  const onSkipPostProcessing =
    props.dictation?.onSkipPostProcessing ?? props.onSkipPostProcessing ?? noop;
  return (
    <ComposerSpeechButton
      inPill={props.inPill}
      state={props.state}
      shortcutLabel={props.shortcutLabel}
      disabled={props.disabled}
      size={props.size}
      unavailableReason={props.unavailableReason}
      floatingStatus={props.floatingStatus}
      download={props.download}
      dictation={{
        level: props.level ?? props.dictation?.level ?? 0,
        recordingStartedAt: props.recordingStartedAt ?? props.dictation?.recordingStartedAt,
        recordingLimitSeconds:
          props.recordingLimitSeconds ?? props.dictation?.recordingLimitSeconds,
        onStop,
        onCancel,
        onSkipPostProcessing,
      }}
      onStart={props.onStart}
      onPrewarm={props.onPrewarm}
    />
  );
}

/** A first-use model download, reported where the mic sits until dictation can start. */
function ComposerSpeechDownload(props: {
  progress: NonNullable<DownloadProgress>;
  onCancel(): void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { status } = resolveSpeechPresentation(
    { phase: "preparing", error: null, errorAction: null },
    props.progress,
    messages,
  );
  return (
    <VoiceInputPill>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm-pill"
            variant="ghost"
            aria-label={gt`Cancel download`}
            onPointerDown={keepFocus}
            onClick={props.onCancel}
            className="shrink-0"
          />
        }
        label={gt`Cancel download`}
      >
        <XIcon />
      </SharedTooltipTrigger>
      <div role="status" className="flex min-w-0 items-center gap-2 pe-2.5">
        <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
        <span className="min-w-0 truncate text-body text-muted-foreground">{status}</span>
      </div>
    </VoiceInputPill>
  );
}

/**
 * While a draft records, a full row of level bars stands in for its text. It subscribes to the
 * level itself, so the editor around it does not re-render many times a second.
 */
export function ComposerDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  /** `row` fills an empty draft; `pill` is the short meter that floats above a draft with text. `compact` shares the controls row. */
  size?: "row" | "pill" | "compact";
}) {
  const session = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { levels } = useVoiceInputSessionActivity(session, props.ownerKey);
  // After Stop the bars hold their last shape, dimmed, until the transcript takes their place.
  return (
    <VoiceLevelLine
      revision={levels}
      history={session?.getLevelHistory() ?? SILENT_LEVEL_HISTORY}
      fadeEdges
      className={cn(
        "text-foreground",
        props.size === "pill"
          ? "h-5 w-40 shrink-0"
          : props.size === "compact"
            ? "h-5 min-w-6 flex-1"
            : "h-8 w-full",
        !props.live && "opacity-50",
      )}
    />
  );
}

/**
 * The level meter for a draft that already had text when dictation began. It floats above the
 * composer, so the text stays readable while its transcript is on the way.
 */
export function ComposerDictationLevelPill(props: { ownerKey: string; live: boolean }) {
  return (
    // The capsule is translucent; this backs it so the conversation under it does not show through.
    <div className="rounded-full bg-popover shadow-lg">
      <VoiceInputPill>
        <span className="flex items-center px-3">
          <ComposerDictationLevel size="pill" ownerKey={props.ownerKey} live={props.live} />
        </span>
      </VoiceInputPill>
    </div>
  );
}

/**
 * Silence is not a failure: its note is quiet and clears itself. True while `state` is that note,
 * which `onDismiss` ends after a moment.
 */
export function useQuietNoSpeech(state: VoiceInputState, onDismiss: () => void): boolean {
  const heardNothing = state.phase === "error" && state.errorCode === "no-speech";
  const dismiss = useEffectEvent(onDismiss);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (!heardNothing) return;
    const timer = window.setTimeout(dismiss, 2_500);
    return () => window.clearTimeout(timer);
  }, [heardNothing]);
  return heardNothing;
}

/**
 * What dictation has to say while its control stays put: a failure and how to recover, a model
 * download with its cancel, or transcript cleanup with Skip. Null when there is nothing to say.
 */
export function ComposerSpeechNotice(props: {
  state: VoiceInputState;
  download: DownloadProgress;
  disabled?: boolean | undefined;
  onStart(): void;
  onCancel(): void;
  onCancelDownload(): void;
  onSkipPostProcessing(): void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { phase } = props.state;
  const heardNothing = useQuietNoSpeech(props.state, props.onCancel);

  const content =
    phase === "idle" && props.download ? (
      <ComposerSpeechDownload progress={props.download} onCancel={props.onCancelDownload} />
    ) : heardNothing ? (
      <VoiceInputPill>
        <span role="status" className="px-3 text-body text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    ) : phase === "error" ? (
      <VoiceInputErrorPill
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    ) : phase === "post-processing" ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 ps-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-body text-muted-foreground">
            {resolveSpeechPresentation(props.state, null, messages).status}
          </span>
        </div>
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      </VoiceInputPill>
    ) : null;
  // The capsules are translucent; this backs them so text under the notice does not show through.
  return content ? (
    <div className="absolute end-0 bottom-full z-20 mb-2 w-max max-w-[min(22rem,100%)] rounded-full bg-popover shadow-lg">
      {content}
    </div>
  ) : null;
}
