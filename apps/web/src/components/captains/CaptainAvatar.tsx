import type { CaptainAvatar as Avatar, CaptainKind } from "@t3tools/contracts";
import { useId, type CSSProperties, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import {
  captainCreatures,
  CHORUS_BANKS,
  chorusColors,
  chorusDesign,
  CREATURE_METRICS,
  CREATURE_RAYS,
  creatureColors,
  creatureLight,
  creatureTier,
  ellipseArcs,
  orbitAxes,
  pointOnEllipse,
  rollingWave,
  star4,
  type CreatureTier,
  type CreatureWave,
  type Point,
} from "@t3tools/client-runtime/state/captain-creatures";
import {
  captainEmblemOf,
  captainPaletteFor,
  DUET_EMBLEM_ORDER,
  DUET_PALETTE_ORDER,
  DUET_PALETTE_SWATCH,
  duetAvatar,
  type DuetEmblem,
  type DuetPalette,
} from "@t3tools/client-runtime/state/captain-palette";
import "./CaptainAvatar.css";

/** Each size's frame class and pixel size; 32px and under draw the creature's small tier. */
const captainAvatarSizes = {
  row: { frame: "size-4", px: 16 },
  header: { frame: "size-[18px]", px: 18 },
  sidebar: { frame: "size-7", px: 28 },
  picker: { frame: "size-5", px: 20 },
  hero: { frame: "size-11", px: 44 },
  profile: { frame: "size-14", px: 56 },
  portrait: { frame: "size-20", px: 80 },
} as const;

type CaptainAvatarSize = keyof typeof captainAvatarSizes;

/**
 * `offline` greys the creature for a Duet whose machine is unreachable; `failed` holds after the
 * latest turn ended in error until a new turn starts.
 */
export type CaptainAvatarState = "archived" | "idle" | "offline" | "waiting" | "working" | "failed";
type CaptainAvatarPose = CaptainAvatarState | "done";

export function randomCaptainAvatar(): Avatar {
  const pick = <T,>(values: ReadonlyArray<T>) => values[Math.floor(Math.random() * values.length)]!;
  return duetAvatar(pick(DUET_EMBLEM_ORDER), pick(DUET_PALETTE_ORDER));
}

const pct = (value: number) => `${value}%`;
const round = (value: number) => Math.round(value * 100) / 100;

/** A full-stage layer holding one static SVG; CSS moves the layer by transform and opacity. */
function Layer({
  part,
  origin,
  style,
  children,
}: {
  part: string;
  origin?: Point | undefined;
  style?: CSSProperties | undefined;
  children: ReactNode;
}) {
  return (
    <span
      data-part={part}
      style={{
        ...(origin ? { transformOrigin: `${pct(origin[0])} ${pct(origin[1])}` } : null),
        ...style,
      }}
    >
      <svg aria-hidden viewBox="0 0 100 100">
        {children}
      </svg>
    </span>
  );
}

/** A small glyph placed in the stage, such as the perched pet. */
function Still({
  part,
  at,
  size,
  style,
  children,
}: {
  part: string;
  at: Point;
  size: number;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <span
      data-part={part}
      data-still=""
      style={{
        left: pct(round(at[0] - size / 2)),
        top: pct(round(at[1] - size / 2)),
        width: pct(round(size)),
        height: pct(round(size)),
        ...style,
      }}
    >
      <svg aria-hidden viewBox="0 0 20 20">
        {children}
      </svg>
    </span>
  );
}

/** A window the white wave rolls through, fading into the body at both ends. */
function Wave({
  part = "wave",
  wave,
  stroke,
  width,
  fade,
}: {
  part?: string;
  wave: CreatureWave;
  stroke: string;
  width: number;
  fade: number | null;
}) {
  const strip = rollingWave(wave);
  return (
    <span
      data-part={part}
      data-fade={fade === null ? undefined : ""}
      style={
        {
          left: pct(wave.x),
          top: pct(wave.y),
          width: pct(wave.w),
          height: pct(wave.h),
          ...(fade === null ? null : { "--wave-fade": pct(round((fade / wave.w) * 100)) }),
        } as CSSProperties
      }
    >
      <span
        data-part="strip"
        data-roll={wave.rev ? "reverse" : "forward"}
        style={{ width: pct(strip.stripWidth), "--wave-roll": pct(strip.roll) } as CSSProperties}
      >
        <svg aria-hidden viewBox={`0 0 ${strip.viewWidth} ${wave.h}`} preserveAspectRatio="none">
          <path
            d={strip.d}
            fill="none"
            stroke={stroke}
            strokeWidth={width}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </span>
  );
}

function petGlyph(path: string, fill: string, tier: CreatureTier) {
  return (
    <path
      d={path}
      fill={fill}
      stroke="var(--duet-creature-cutout)"
      strokeWidth={CREATURE_METRICS[tier].petOutline}
      paintOrder="stroke"
      strokeLinejoin="round"
    />
  );
}

/**
 * A Duet creature, soft matte: the emblem's body under a broad low-contrast light, a hairline rim,
 * a white wave and a pet that carries the status. Every layer is static SVG in its own HTML span.
 */
function DuetCreature({
  emblem,
  palette,
  tier,
  pose,
}: {
  emblem: DuetEmblem;
  palette: DuetPalette;
  tier: CreatureTier;
  pose: CaptainAvatarPose;
}) {
  const id = useId();
  const design = captainCreatures[emblem];
  const ink = DUET_PALETTE_SWATCH[palette].ink;
  const colors = creatureColors(ink, emblem);
  const metrics = CREATURE_METRICS[tier];
  const lg = tier === "lg";
  const light = creatureLight(design);
  const ring = "ring" in design ? design.ring : null;
  const screen = "screen" in design ? design.screen : null;
  const sea = "sea" in design ? design.sea : null;
  const ground = "ground" in design && lg ? design.ground : null;
  const rays = "rays" in design;
  const { pet } = design;
  const orbit = pet.orbit;
  const petSize = metrics.pet;
  const glyph = petGlyph(pet.path, "var(--creature-pet)", tier);
  const showOrbit = pose === "working" || pose === "done";
  const orbitArcs = pose === "working" && ring === null ? ellipseArcs(orbit) : null;
  const ringArcs = ring === null ? null : ellipseArcs(ring);
  const fade = lg ? 7 : 4;
  const zoom = metrics.zoom;
  const bodyFill = `url(#${id}-body)`;
  const orbitPet = (half: "front" | "back") => (
    <Layer part={`orbit-${half}`} origin={[orbit.cx, orbit.cy]}>
      <svg
        x={round(orbit.cx - petSize / 2)}
        y={round(orbit.cy - petSize / 2)}
        width={petSize}
        height={petSize}
        viewBox="0 0 20 20"
        overflow="visible"
      >
        {glyph}
      </svg>
    </Layer>
  );
  const ringLayer = (arc: "back" | "front") =>
    ringArcs ? (
      <Layer part="ring">
        {arc === "front" ? (
          <path
            d={ringArcs.front}
            transform={ringArcs.transform}
            fill="none"
            stroke="var(--duet-creature-cutout)"
            strokeWidth={metrics.ring + 3}
            strokeLinecap="round"
          />
        ) : null}
        <path
          d={ringArcs[arc]}
          transform={ringArcs.transform}
          fill="none"
          stroke="var(--creature-ring)"
          strokeWidth={metrics.ring}
          strokeLinecap="round"
        />
      </Layer>
    ) : null;
  const guide = (arc: "back" | "front") =>
    orbitArcs ? (
      <Layer part="guide">
        <path
          d={orbitArcs[arc]}
          transform={orbitArcs.transform}
          fill="none"
          stroke="var(--creature-pet)"
          strokeOpacity={arc === "back" ? 0.55 : 0.75}
          strokeWidth={1.6}
          strokeDasharray="1 4"
          strokeLinecap="round"
        />
      </Layer>
    ) : null;
  const [fx, fy] = pet.fallen;
  const [px, py] = pet.perch;
  const axes = showOrbit ? orbitAxes(orbit) : null;

  return (
    <span
      data-captain-creature={emblem}
      data-part="zoom"
      style={
        {
          inset: pct(round((-(zoom - 1) / 2) * 100)),
          "--creature-pet-dark": colors.pet.dark,
          "--creature-pet-light": colors.pet.light,
          "--creature-ring-dark": colors.ring.dark,
          "--creature-ring-light": colors.ring.light,
          ...(axes && {
            "--orbit-ax": pct(axes.ax),
            "--orbit-ay": pct(axes.ay),
            "--orbit-bx": pct(axes.bx),
            "--orbit-by": pct(axes.by),
          }),
        } as CSSProperties
      }
    >
      {ground ? (
        <Layer part="ground" origin={[50, ground.y]}>
          <defs>
            <radialGradient id={`${id}-ground`}>
              <stop offset="0" stopColor="var(--creature-black)" stopOpacity={0.26} />
              <stop offset="1" stopColor="var(--creature-black)" stopOpacity={0} />
            </radialGradient>
          </defs>
          <ellipse cx={50} cy={ground.y} rx={ground.rx} ry={2.8} fill={`url(#${id}-ground)`} />
        </Layer>
      ) : null}
      <span
        data-part="rig"
        style={{
          transformOrigin: `${pct(design.origin[0])} ${pct(ground?.y ?? design.origin[1])}`,
        }}
      >
        {ringLayer("back")}
        {rays ? (
          <Layer part="rays" origin={[50, 50]}>
            <path
              d={CREATURE_RAYS}
              stroke={colors.rays}
              strokeWidth={lg ? metrics.ray : 6.4}
              strokeLinecap="round"
            />
          </Layer>
        ) : null}
        {showOrbit ? orbitPet("back") : null}
        {guide("back")}
        <span
          data-part="body"
          style={{ transformOrigin: `${pct(design.origin[0])} ${pct(design.origin[1])}` }}
        >
          <svg aria-hidden viewBox="0 0 100 100" data-captain-creature-body="">
            <defs>
              <radialGradient
                id={`${id}-body`}
                gradientUnits="userSpaceOnUse"
                cx={light.cx}
                cy={light.cy}
                r={light.r}
              >
                <stop offset="0" stopColor={colors.light} />
                <stop offset=".55" stopColor={ink} />
                <stop offset="1" stopColor={colors.shade} />
              </radialGradient>
              {emblem === "orbit" && lg ? (
                <clipPath id={`${id}-planet`}>
                  <path d={design.body} />
                </clipPath>
              ) : null}
            </defs>
            <path d={design.body} fill={bodyFill} />
            {lg ? (
              <path
                d={design.body}
                fill="none"
                stroke={colors.rim}
                strokeOpacity={0.45}
                strokeWidth={1.1}
              />
            ) : null}
            {screen ? (
              <>
                <rect
                  x={screen.x}
                  y={screen.y}
                  width={screen.w}
                  height={screen.h}
                  rx={screen.r}
                  fill={colors.screen}
                />
                {lg ? (
                  <rect
                    x={screen.x}
                    y={screen.y}
                    width={screen.w}
                    height={screen.h}
                    rx={screen.r}
                    fill="none"
                    stroke="var(--creature-black)"
                    strokeOpacity={0.22}
                    strokeWidth={1}
                  />
                ) : null}
              </>
            ) : null}
            {emblem === "orbit" && ring && lg ? (
              <g clipPath={`url(#${id}-planet)`} transform={`rotate(${ring.tilt} 50 50)`}>
                <rect
                  x={20}
                  y={40.5}
                  width={60}
                  height={4}
                  fill="var(--creature-white)"
                  opacity={0.13}
                />
                <rect
                  x={20}
                  y={55}
                  width={60}
                  height={3}
                  fill="var(--creature-black)"
                  opacity={0.12}
                />
              </g>
            ) : null}
          </svg>
          {design.waves.map((wave) => (
            <Wave
              key={`${wave.x}:${wave.y}`}
              wave={wave}
              stroke="var(--creature-white)"
              width={metrics.wave}
              fade={fade}
            />
          ))}
          {screen ? (
            <Layer part="cursor">
              <rect x={59} y={54} width={9} height={3.6} rx={1.4} fill="var(--creature-white)" />
            </Layer>
          ) : null}
        </span>
        {sea ? (
          <Wave
            part="sea"
            wave={sea}
            stroke="var(--duet-creature-line)"
            width={metrics.sea}
            fade={null}
          />
        ) : null}
        {sea && lg ? (
          <Layer part="reflection">
            <g stroke={ink} strokeWidth={2.6} strokeLinecap="round" opacity={0.5}>
              <path d="M38 78H62" />
              <path d="M44 83.5H56" />
            </g>
          </Layer>
        ) : null}
        {ringLayer("front")}
        {showOrbit ? orbitPet("front") : null}
        {guide("front")}
        <Still part="perch" at={pet.perch} size={petSize}>
          {glyph}
        </Still>
        {pose === "waiting" ? (
          <Still part="perch-needs" at={pet.perch} size={petSize * (lg ? 1.2 : 1.3)}>
            {petGlyph(pet.path, "var(--creature-needs)", tier)}
          </Still>
        ) : null}
        {pose === "done" ? (
          <Still part="perch-done" at={pet.perch} size={petSize * 1.2}>
            {petGlyph(pet.path, "var(--creature-done)", tier)}
          </Still>
        ) : null}
        {pose === "offline" ? (
          <Still part="perch-offline" at={pet.perch} size={petSize}>
            <path
              d={pet.path}
              fill="none"
              stroke="var(--creature-offline)"
              strokeWidth={lg ? 2.4 : 3.2}
              strokeLinejoin="round"
            />
          </Still>
        ) : null}
        {pose === "failed" ? (
          <Still
            part="fallen"
            at={pet.fallen}
            size={petSize}
            style={
              {
                "--fall-x": pct(round(((px - fx) / petSize) * 100)),
                "--fall-y": pct(round(((py - fy) / petSize) * 100)),
              } as CSSProperties
            }
          >
            {petGlyph(pet.path, "var(--creature-failed)", tier)}
          </Still>
        ) : null}
        {pose === "working" ? (
          <Still part="perch-working" at={pointOnEllipse(orbit, 70)} size={petSize}>
            {petGlyph(pet.path, "var(--creature-working)", tier)}
          </Still>
        ) : null}
      </span>
    </span>
  );
}

/**
 * Chorus is threebot's Bot's cousin: a ball holding a night sky, three cloud banks, sparkles and the
 * family's white wave where the Bot has eyes. Its states are weather: a comet while it works, an
 * amber beacon when it needs the user, a sparkle shower when done, a coral rim arc on failure and a
 * rising moon while offline.
 */
function ChorusCreature({
  palette,
  tier,
  pose,
}: {
  palette: DuetPalette;
  tier: CreatureTier;
  pose: CaptainAvatarPose;
}) {
  const id = useId();
  const ink = DUET_PALETTE_SWATCH[palette].ink;
  const colors = chorusColors(ink);
  const lg = tier === "lg";
  const petSize = lg ? 15 : 19;
  const sky = `url(#${id}-sky)`;
  const star = (fill: string) => <path d={chorusDesign.pet.path} fill={fill} />;
  const perch = chorusDesign.pet.perch;
  const waveWidth = lg ? 4.2 * 0.95 : 6 * 0.9;

  return (
    <span data-captain-creature="chorus" data-part="zoom" style={{ inset: 0 }}>
      <span data-part="rig" style={{ transformOrigin: "50% 90%" }}>
        <span data-part="disc">
          <Layer part="sky">
            <defs>
              <linearGradient
                id={`${id}-sky`}
                gradientUnits="userSpaceOnUse"
                x1={20}
                y1={4}
                x2={70}
                y2={96}
              >
                <stop offset="0" stopColor={colors.sky[0]} />
                <stop offset=".5" stopColor={colors.sky[1]} />
                <stop offset="1" stopColor={colors.sky[2]} />
              </linearGradient>
            </defs>
            <rect width={100} height={100} fill={sky} />
            {lg
              ? chorusDesign.dots.map(([x, y], index) => (
                  <circle
                    key={`${x}:${y}`}
                    cx={x}
                    cy={y}
                    r={index % 3 ? 0.55 : 0.8}
                    fill={colors.spark}
                    opacity={index % 2 ? 0.55 : 0.85}
                  />
                ))
              : null}
            {lg
              ? chorusDesign.sparks.map(([x, y, r]) => (
                  <path key={`${x}:${y}`} d={star4(x, y, r)} fill={colors.spark} opacity={0.9} />
                ))
              : null}
          </Layer>
          {pose === "working" ? (
            <Layer part="comet" origin={[50, 110]}>
              {lg ? (
                <path d="M35 22.6Q44 22 50 22Q44 22 35 21.4Z" fill={colors.spark} opacity={0.45} />
              ) : null}
              <svg
                x={50 - petSize / 2}
                y={22 - petSize / 2}
                width={petSize}
                height={petSize}
                viewBox="0 0 20 20"
                overflow="visible"
              >
                {star(colors.spark)}
              </svg>
            </Layer>
          ) : null}
          {pose === "offline" ? (
            <Layer part="moon">
              <path
                transform="translate(66 14) scale(.95)"
                d={chorusDesign.moon}
                fill={colors.moon}
              />
            </Layer>
          ) : null}
          <Wave
            wave={chorusDesign.wave}
            stroke="var(--creature-white)"
            width={waveWidth}
            fade={lg ? 7 : 4}
          />
          {CHORUS_BANKS.map((name) => {
            const bank = chorusDesign.banks[name];
            return (
              <Layer key={name} part={`cloud-${name}`}>
                <defs>
                  <linearGradient id={`${id}-${name}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={colors.crest[name]} />
                    <stop offset=".55" stopColor={colors.base[name]} />
                  </linearGradient>
                </defs>
                <path d={bank.mass} fill={colors.base[name]} />
                {bank.puffs.map((puff) => (
                  <circle
                    key={`${puff.cx}:${puff.cy}`}
                    cx={puff.cx}
                    cy={puff.cy}
                    r={puff.r}
                    fill={`url(#${id}-${name})`}
                  />
                ))}
              </Layer>
            );
          })}
          {pose === "failed" || pose === "offline" ? (
            <Layer part="shade">
              <rect width={100} height={100} fill={chorusDesign.night} />
            </Layer>
          ) : null}
          <Still part="perch" at={perch} size={petSize}>
            {star(colors.spark)}
          </Still>
          {pose === "waiting" ? (
            <Still part="perch-needs" at={perch} size={petSize * 1.35}>
              {star("var(--creature-needs)")}
            </Still>
          ) : null}
          {pose === "done" ? (
            <Still part="perch-done" at={perch} size={petSize * 1.25}>
              {star("var(--creature-done)")}
            </Still>
          ) : null}
          {pose === "offline" ? (
            <Still part="perch-offline" at={perch} size={petSize}>
              <path
                d={chorusDesign.pet.path}
                fill="none"
                stroke="var(--creature-chorus-offline)"
                strokeWidth={2}
              />
            </Still>
          ) : null}
          {pose === "working" ? (
            <Still part="perch-working" at={perch} size={petSize * 1.1}>
              {star("var(--creature-working)")}
            </Still>
          ) : null}
        </span>
        <Layer part="rim">
          <circle
            cx={50}
            cy={50}
            r={lg ? 49.2 : 48.6}
            fill="none"
            stroke={colors.rim}
            strokeOpacity={0.55}
            strokeWidth={lg ? 1.4 : 2.2}
          />
        </Layer>
        {pose === "failed" ? (
          <Layer part="fail-arc">
            <path
              d={chorusDesign.failArc}
              fill="none"
              stroke="var(--creature-failed)"
              strokeWidth={lg ? 4 : 6}
              strokeLinecap="round"
            />
          </Layer>
        ) : null}
      </span>
      {lg && pose === "done"
        ? chorusDesign.shower.map(([dx, dy], index) => (
            <Layer
              key={`${dx}:${dy}`}
              part="shower"
              style={
                {
                  "--shower-x": pct(dx),
                  "--shower-y": pct(dy),
                  animationDelay: `${900 + index * 60}ms`,
                } as CSSProperties
              }
            >
              <path
                d={star4(50, 50, index % 2 ? 3.2 : 4.4)}
                fill={index % 2 ? "var(--creature-done)" : colors.spark}
              />
            </Layer>
          ))
        : null}
    </span>
  );
}

export function CaptainAvatar({
  avatar,
  kind,
  size = "row",
  state = "idle",
  celebrate = false,
  animateOnMount = false,
  className,
}: {
  avatar: Avatar;
  /** A Chorus draws as threebot's cousin rather than a Duet creature. */
  kind?: CaptainKind | undefined;
  size?: CaptainAvatarSize;
  state?: CaptainAvatarState;
  /** Plays the Done one-shot while settling back to idle. */
  celebrate?: boolean;
  animateOnMount?: boolean;
  className?: string;
}) {
  const palette = captainPaletteFor({ avatar, kind });
  const emblem = captainEmblemOf(avatar);
  const { frame, px } = captainAvatarSizes[size];
  const tier = creatureTier(px);
  const pose = celebrate && state === "idle" ? "done" : state;

  return (
    <span
      ref={pose === "working" ? observeVisibleAnimation : undefined}
      aria-hidden
      data-captain-avatar=""
      data-captain-state={state}
      data-captain-pose={pose}
      data-captain-tier={tier}
      data-captain-chorus={kind === "chorus" ? "" : undefined}
      data-captain-celebrate={celebrate ? "true" : undefined}
      data-captain-animate-on-mount={animateOnMount ? "true" : undefined}
      data-duet-palette={palette}
      className={cn(
        "relative inline-flex shrink-0 overflow-visible",
        frame,
        state === "archived" && "opacity-50 grayscale",
        className,
      )}
    >
      {kind === "chorus" ? (
        <ChorusCreature palette={palette} tier={tier} pose={pose} />
      ) : (
        <DuetCreature emblem={emblem} palette={palette} tier={tier} pose={pose} />
      )}
    </span>
  );
}
