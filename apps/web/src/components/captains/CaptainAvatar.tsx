import type { CaptainAvatar as Avatar, CaptainKind } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { cn } from "../../lib/utils";
import {
  captainEmblemOf,
  DUET_EMBLEM_ORDER,
  duetAvatar,
  type DuetEmblem,
} from "@t3tools/client-runtime/state/captain-palette";
import {
  CHORUS_EMBLEM_SVG,
  DUET_EMBLEM_SVG,
  NIGHT_SKY_LAYERS,
  emblemMotionPolicy,
  nightSkySvg,
  svgDataUri,
  type NightSkyEmblem,
} from "@t3tools/client-runtime/state/night-sky";
import { observeEmblemStage } from "./emblemAnimation";

const captainAvatarSizes = {
  row: [16, "size-4"],
  header: [18, "size-[18px]"],
  sidebar: [28, "size-7"],
  fleet: [22, "size-[22px]"],
  compactProfile: [34, "size-[34px]"],
  picker: [20, "size-5"],
  editorPicker: [24, "size-6"],
  chip: [20, "size-5"],
  hero: [44, "size-11"],
  profile: [56, "size-14"],
  portrait: [80, "size-20"],
} as const;

type CaptainAvatarSize = keyof typeof captainAvatarSizes;
export type CaptainAvatarState = "archived" | "idle" | "offline" | "waiting" | "working" | "failed";

const EMBLEM_URIS = Object.fromEntries(
  DUET_EMBLEM_ORDER.map((emblem) => [emblem, svgDataUri(DUET_EMBLEM_SVG[emblem])]),
) as Record<DuetEmblem, string>;
const CHORUS_URI = svgDataUri(CHORUS_EMBLEM_SVG);
const LAYERS = Object.fromEntries(
  Object.entries(NIGHT_SKY_LAYERS).map(([emblem, layers]) => [
    emblem,
    layers.map(({ body, ...layer }) => ({ ...layer, src: svgDataUri(nightSkySvg(body, 32)) })),
  ]),
);

export function randomCaptainAvatar(): Avatar {
  return duetAvatar(DUET_EMBLEM_ORDER[Math.floor(Math.random() * DUET_EMBLEM_ORDER.length)]!);
}

export function CaptainAvatar({
  avatar,
  kind,
  size = "row",
  state = "idle",
  captainId,
  idleRepeat = false,
  className,
}: {
  avatar: Avatar;
  kind?: CaptainKind | undefined;
  size?: CaptainAvatarSize;
  state?: CaptainAvatarState;
  captainId?: string | undefined;
  idleRepeat?: boolean;
  className?: string | undefined;
}) {
  const emblem = kind === "chorus" ? "night-sky" : captainEmblemOf(avatar);
  const [pixels, sizeClass] = captainAvatarSizes[size];
  return (
    <EmblemStage
      key={emblem}
      emblem={emblem}
      size={pixels}
      state={state}
      id={captainId ?? emblem}
      picker={size === "picker" || size === "editorPicker"}
      appear={size === "compactProfile"}
      idleRepeat={idleRepeat}
      className={cn(sizeClass, className)}
    />
  );
}

function EmblemStage({
  emblem,
  size,
  state,
  id,
  picker,
  appear,
  idleRepeat,
  className,
}: {
  emblem: NightSkyEmblem;
  size: number;
  state: CaptainAvatarState;
  id: string;
  picker: boolean;
  appear: boolean;
  idleRepeat: boolean;
  className: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const controller = useRef<ReturnType<typeof observeEmblemStage> | null>(null);
  const layered = emblemMotionPolicy(size, picker).signatureOnHover;
  const stopped = state === "archived";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the layer animations to the intersection observer and local pointer events
  useEffect(() => {
    const element = root.current;
    if (!element || stopped) return;
    const instance = observeEmblemStage(
      element,
      emblem,
      size,
      id,
      picker,
      appear,
      idleRepeat,
      (element.dataset.captainState as CaptainAvatarState | undefined) ?? "idle",
    );
    controller.current = instance;
    return () => {
      instance.dispose();
      controller.current = null;
    };
  }, [emblem, size, id, picker, appear, idleRepeat, stopped]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes WAAPI animations with the Duet state
  useEffect(() => controller.current?.update(state), [state]);

  return (
    <span
      ref={root}
      aria-hidden
      data-captain-avatar=""
      data-captain-state={state}
      data-captain-emblem={emblem}
      data-captain-chorus={emblem === "night-sky" ? "" : undefined}
      className={cn(
        "relative inline-flex shrink-0 motion-safe:transition-opacity motion-safe:duration-400 forced-colors:duration-150",
        state === "offline" &&
          (emblem === "night-sky" ? "opacity-55 grayscale" : "opacity-55 saturate-25"),
        state === "archived" && "opacity-50 grayscale motion-safe:transition-none",
        className,
      )}
    >
      <span data-emblem-moment="" className="absolute inset-0">
        <span
          data-emblem-stage=""
          className="absolute inset-0"
          style={emblem === "lantern" ? { transformOrigin: "50% 6.25%" } : undefined}
        >
          {layered && !stopped ? (
            LAYERS[emblem]?.map(({ name, origin, opacity, src }) => (
              <img
                key={name}
                alt=""
                draggable={false}
                src={src}
                data-sky-layer={name}
                className="absolute inset-0 size-full select-none"
                style={{ opacity, transformOrigin: `${origin[0] / 0.32}% ${origin[1] / 0.32}%` }}
              />
            ))
          ) : (
            <img
              alt=""
              draggable={false}
              src={emblem === "night-sky" ? CHORUS_URI : EMBLEM_URIS[emblem]}
              className="size-full select-none"
            />
          )}
        </span>
      </span>
    </span>
  );
}
