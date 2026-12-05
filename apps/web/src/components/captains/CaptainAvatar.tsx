import type { CaptainAvatar as Avatar, CaptainKind } from "@t3tools/contracts";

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
  svgDataUri,
} from "@t3tools/client-runtime/state/night-sky";

const captainAvatarSizes = {
  row: "size-4",
  header: "size-[18px]",
  sidebar: "size-7",
  picker: "size-5",
  hero: "size-11",
  profile: "size-14",
  portrait: "size-24",
} as const;

type CaptainAvatarSize = keyof typeof captainAvatarSizes;

/**
 * Emblems are static; only `offline` (dimmed) and `archived` (greyed) change how one draws. The other
 * states ride along as data for rows that show status in words or badges.
 */
export type CaptainAvatarState = "archived" | "idle" | "offline" | "waiting" | "working" | "failed";

const EMBLEM_URIS = Object.fromEntries(
  DUET_EMBLEM_ORDER.map((emblem) => [emblem, svgDataUri(DUET_EMBLEM_SVG[emblem])]),
) as Record<DuetEmblem, string>;
const CHORUS_URI = svgDataUri(CHORUS_EMBLEM_SVG);

export function randomCaptainAvatar(): Avatar {
  return duetAvatar(DUET_EMBLEM_ORDER[Math.floor(Math.random() * DUET_EMBLEM_ORDER.length)]!);
}

export function CaptainAvatar({
  avatar,
  kind,
  size = "row",
  state = "idle",
  className,
}: {
  avatar: Avatar;
  /** A Chorus always draws the night-sky emblem, whatever its stored avatar says. */
  kind?: CaptainKind | undefined;
  size?: CaptainAvatarSize;
  state?: CaptainAvatarState;
  className?: string;
}) {
  const chorus = kind === "chorus";
  const emblem = captainEmblemOf(avatar);
  return (
    <span
      aria-hidden
      data-captain-avatar=""
      data-captain-state={state}
      data-captain-emblem={chorus ? "night-sky" : emblem}
      data-captain-chorus={chorus ? "" : undefined}
      className={cn(
        "relative inline-flex shrink-0",
        captainAvatarSizes[size],
        state === "offline" && "opacity-55 saturate-25",
        state === "archived" && "opacity-50 grayscale",
        className,
      )}
    >
      <img
        alt=""
        draggable={false}
        src={chorus ? CHORUS_URI : EMBLEM_URIS[emblem]}
        className="size-full select-none"
      />
    </span>
  );
}
