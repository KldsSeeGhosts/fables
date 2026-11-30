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
  desaturateInk,
  ellipseArcs,
  failedInk,
  orbitStops,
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
  DUET_PALETTE_SWATCH,
  type DuetEmblem,
} from "@t3tools/client-runtime/state/captain-palette";
import type { Captain } from "@t3tools/contracts";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, useAnimatedValue, View } from "react-native";
import Reanimated, {
  cancelAnimation,
  Easing as WorkletEasing,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Mask,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { statusMotionEase, useStatusMotionAllowed } from "../../lib/status-motion";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { CREATURE_MOTION_MS, orbMoves, swayEasing } from "./duetOrbMotion";
import type { DuetTokens } from "./duetTokens";
import { useDuetTokens } from "./useDuetTokens";

/** The creature's state, as desktop's creature shows it. */
export type DuetCreatureState = "idle" | "working" | "waiting" | "failed" | "offline";

type CreatureCaptain = Pick<Captain, "id" | "avatar"> & Partial<Pick<Captain, "kind">>;

/** An offline Duet becomes slate at 60%; an offline Chorus keeps a third of its colour. */
const OFFLINE_CHORUS_SATURATION = 0.35;
const OFFLINE_OPACITY = 0.6;
const FLATTENED = 0.14;

type Creature =
  | { readonly kind: "chorus"; readonly ink: string }
  | { readonly kind: "duet"; readonly emblem: DuetEmblem; readonly ink: string };

function creatureOf(captain: CreatureCaptain, state: DuetCreatureState): Creature {
  const palette =
    state === "offline" && captain.kind !== "chorus"
      ? "slate"
      : captainPaletteFor({ avatar: captain.avatar, kind: captain.kind });
  const swatch = DUET_PALETTE_SWATCH[palette].ink;
  if (captain.kind === "chorus") {
    return {
      kind: "chorus",
      ink: state === "offline" ? desaturateInk(swatch, OFFLINE_CHORUS_SATURATION) : swatch,
    };
  }
  return {
    kind: "duet",
    emblem: captainEmblemOf(captain.avatar),
    ink: state === "failed" ? failedInk(swatch) : swatch,
  };
}

function useStatusColors() {
  const tokens = useDuetTokens();
  const dark = useAppearancePreferences().themeAppearance === "dark";
  return {
    dark,
    cutout: tokens.sidebar,
    line: tokens.line,
    needs: tokens.needsInputRing,
    failed: tokens.failed,
    done: tokens.ready,
    working: tokens.working,
    offline: tokens.placeholder,
    white: tokens.creatureWhite,
    black: tokens.creatureBlack,
  };
}
type StatusColors = ReturnType<typeof useStatusColors>;

const svgId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "-");

/** Draws the stage zoomed past its frame, as web does, so pets and rays may overhang it. */
function Stage(props: {
  readonly size: number;
  readonly zoom: number;
  readonly children: ReactNode;
}) {
  const drawn = props.size * props.zoom;
  const offset = (props.size - drawn) / 2;
  return (
    <View style={{ width: props.size, height: props.size }}>
      <View
        style={{ position: "absolute", left: offset, top: offset, width: drawn, height: drawn }}
      >
        {props.children}
      </View>
    </View>
  );
}

function PetGlyph(props: {
  readonly path: string;
  readonly at: Point;
  readonly size: number;
  readonly fill: string;
  readonly cutout?: string | undefined;
  readonly outline?: number;
  readonly rotate?: number;
}) {
  const scale = props.size / 20;
  const x = props.at[0] - props.size / 2;
  const y = props.at[1] - props.size / 2;
  return (
    <G
      transform={`translate(${x} ${y}) scale(${scale})${props.rotate ? ` rotate(${props.rotate} 10 10)` : ""}`}
    >
      <Path
        d={props.path}
        fill={props.fill}
        stroke={props.cutout}
        strokeWidth={props.cutout ? (props.outline ?? 2.4) : 0}
        strokeLinejoin="round"
      />
      {props.cutout ? <Path d={props.path} fill={props.fill} /> : null}
    </G>
  );
}

/** A still wave: the strip at rest, faded into the body by its stroke at both ends. */
function StillWave(props: {
  readonly id: string;
  readonly wave: CreatureWave;
  readonly stroke: string;
  readonly width: number;
  readonly fade: number | null;
  readonly flat: boolean;
}) {
  const { wave, fade } = props;
  const strip = rollingWave(wave);
  const lift = props.flat ? (wave.h / 2) * (1 - FLATTENED) : 0;
  const stroke = fade === null ? props.stroke : `url(#${props.id}-fade)`;
  return (
    <>
      <Defs>
        <ClipPath id={`${props.id}-clip`}>
          <Rect x={wave.x} y={wave.y} width={wave.w} height={wave.h} />
        </ClipPath>
        {fade === null ? null : (
          <LinearGradient
            id={`${props.id}-fade`}
            gradientUnits="userSpaceOnUse"
            x1={0}
            y1={0}
            x2={wave.w}
            y2={0}
          >
            <Stop offset={0} stopColor={props.stroke} stopOpacity={0} />
            <Stop offset={fade / wave.w} stopColor={props.stroke} stopOpacity={1} />
            <Stop offset={1 - fade / wave.w} stopColor={props.stroke} stopOpacity={1} />
            <Stop offset={1} stopColor={props.stroke} stopOpacity={0} />
          </LinearGradient>
        )}
      </Defs>
      <G clipPath={`url(#${props.id}-clip)`}>
        <G
          transform={`translate(${wave.x} ${wave.y + lift}) scale(1 ${props.flat ? FLATTENED : 1})`}
        >
          <Path
            d={strip.d}
            fill="none"
            stroke={stroke}
            strokeWidth={props.width}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </G>
      </G>
    </>
  );
}

/** The parts of a Duet that never move, split so a moving creature can slot its layers between. */
function useDuetArt(input: {
  readonly emblem: DuetEmblem;
  readonly ink: string;
  readonly tier: CreatureTier;
  readonly state: DuetCreatureState;
  readonly colors: StatusColors;
}) {
  const id = svgId(useId());
  const { emblem, ink, tier, state, colors } = input;
  const design = captainCreatures[emblem];
  const tone = creatureColors(ink, emblem);
  const metrics = CREATURE_METRICS[tier];
  const lg = tier === "lg";
  const light = creatureLight(design);
  const ring = "ring" in design ? design.ring : null;
  const screen = "screen" in design ? design.screen : null;
  const sea = "sea" in design ? design.sea : null;
  const ground = "ground" in design && lg && state !== "offline" ? design.ground : null;
  const flat = state === "failed" || state === "offline";
  const petColor = colors.dark ? tone.pet.dark : tone.pet.light;
  const ringColor = colors.dark ? tone.ring.dark : tone.ring.light;
  const bodyFill = `url(#${id}-body)`;
  const fade = lg ? 7 : 4;

  const ringArc = (arc: "back" | "front") => {
    if (!ring) return null;
    const arcs = ellipseArcs(ring);
    return (
      <G transform={`rotate(${ring.tilt} ${ring.cx} ${ring.cy})`}>
        {arc === "front" ? (
          <Path
            d={arcs.front}
            fill="none"
            stroke={colors.cutout}
            strokeWidth={metrics.ring + 3}
            strokeLinecap="round"
          />
        ) : null}
        <Path
          d={arcs[arc]}
          fill="none"
          stroke={ringColor}
          strokeWidth={metrics.ring}
          strokeLinecap="round"
        />
      </G>
    );
  };

  const defs = (
    <Defs>
      <RadialGradient
        id={`${id}-body`}
        gradientUnits="userSpaceOnUse"
        cx={light.cx}
        cy={light.cy}
        r={light.r}
      >
        <Stop offset={0} stopColor={tone.light} />
        <Stop offset={0.55} stopColor={ink} />
        <Stop offset={1} stopColor={tone.shade} />
      </RadialGradient>
      {ground ? (
        <RadialGradient id={`${id}-ground`}>
          <Stop offset={0} stopColor={colors.black} stopOpacity={0.26} />
          <Stop offset={1} stopColor={colors.black} stopOpacity={0} />
        </RadialGradient>
      ) : null}
      {emblem === "orbit" && lg ? (
        <ClipPath id={`${id}-planet`}>
          <Path d={design.body} />
        </ClipPath>
      ) : null}
    </Defs>
  );

  const back = (
    <>
      {ground ? (
        <Ellipse cx={50} cy={ground.y} rx={ground.rx} ry={2.8} fill={`url(#${id}-ground)`} />
      ) : null}
      {ringArc("back")}
    </>
  );

  const rays =
    "rays" in design ? (
      <Path
        d={CREATURE_RAYS}
        stroke={tone.rays}
        strokeWidth={lg ? metrics.ray : 6.4}
        strokeLinecap="round"
      />
    ) : null;

  const body = (
    <>
      <Path d={design.body} fill={bodyFill} />
      {lg ? (
        <Path
          d={design.body}
          fill="none"
          stroke={tone.rim}
          strokeOpacity={0.45}
          strokeWidth={1.1}
        />
      ) : null}
      {screen ? (
        <>
          <Rect
            x={screen.x}
            y={screen.y}
            width={screen.w}
            height={screen.h}
            rx={screen.r}
            fill={tone.screen}
          />
          {lg ? (
            <Rect
              x={screen.x}
              y={screen.y}
              width={screen.w}
              height={screen.h}
              rx={screen.r}
              fill="none"
              stroke={colors.black}
              strokeOpacity={0.22}
              strokeWidth={1}
            />
          ) : null}
        </>
      ) : null}
      {emblem === "orbit" && ring && lg ? (
        <G clipPath={`url(#${id}-planet)`} transform={`rotate(${ring.tilt} 50 50)`}>
          <Rect x={20} y={40.5} width={60} height={4} fill={colors.white} opacity={0.13} />
          <Rect x={20} y={55} width={60} height={3} fill={colors.black} opacity={0.12} />
        </G>
      ) : null}
    </>
  );

  const stillWaves = (
    <>
      {design.waves.map((wave, index) => (
        <StillWave
          key={`${wave.x}:${wave.y}`}
          id={`${id}-w${index}`}
          wave={wave}
          stroke={colors.white}
          width={metrics.wave}
          fade={fade}
          flat={flat}
        />
      ))}
    </>
  );
  const cursor = screen ? (
    <Rect x={59} y={54} width={9} height={3.6} rx={1.4} fill={colors.white} />
  ) : null;
  const stillSea = sea ? (
    <StillWave
      id={`${id}-sea`}
      wave={sea}
      stroke={colors.line}
      width={metrics.sea}
      fade={null}
      flat={flat}
    />
  ) : null;
  const reflection =
    sea && lg ? (
      <G stroke={ink} strokeWidth={2.6} strokeLinecap="round" opacity={0.5}>
        <Path d="M38 78H62" />
        <Path d="M44 83.5H56" />
      </G>
    ) : null;

  /** Covers that fade a moving wave into the body, painted with the body's own light. */
  const waveCovers = (
    <>
      <Defs>
        {design.waves.map((wave, index) => (
          <Mask
            key={`${wave.x}:${wave.y}`}
            id={`${id}-cover${index}`}
            maskUnits="userSpaceOnUse"
            x={wave.x - 1}
            y={wave.y}
            width={wave.w + 2}
            height={wave.h}
          >
            <Rect
              x={wave.x - 1}
              y={wave.y}
              width={wave.w + 2}
              height={wave.h}
              fill={`url(#${id}-coverfade${index})`}
            />
          </Mask>
        ))}
        {design.waves.map((wave, index) => (
          <LinearGradient
            key={`${wave.x}:${wave.y}`}
            id={`${id}-coverfade${index}`}
            gradientUnits="userSpaceOnUse"
            x1={wave.x}
            y1={0}
            x2={wave.x + wave.w}
            y2={0}
          >
            <Stop offset={0} stopColor={colors.white} />
            <Stop offset={fade / wave.w} stopColor={colors.black} />
            <Stop offset={1 - fade / wave.w} stopColor={colors.black} />
            <Stop offset={1} stopColor={colors.white} />
          </LinearGradient>
        ))}
      </Defs>
      {design.waves.map((wave, index) => (
        <Rect
          key={`${wave.x}:${wave.y}`}
          x={wave.x - 0.3}
          y={wave.y}
          width={wave.w + 0.6}
          height={wave.h}
          fill={screen ? tone.screen : bodyFill}
          mask={`url(#${id}-cover${index})`}
        />
      ))}
    </>
  );

  const petSize = metrics.pet;
  const pet = design.pet;
  const statusPet = (() => {
    switch (state) {
      case "waiting":
        return (
          <PetGlyph
            path={pet.path}
            at={pet.perch}
            size={petSize * (lg ? 1.2 : 1.3)}
            fill={colors.needs}
            cutout={colors.cutout}
            outline={metrics.petOutline}
          />
        );
      case "failed":
        return (
          <PetGlyph
            path={pet.path}
            at={pet.fallen}
            size={petSize}
            fill={colors.failed}
            cutout={colors.cutout}
            outline={metrics.petOutline}
            rotate={38}
          />
        );
      case "offline":
        return (
          <G
            transform={`translate(${pet.perch[0] - petSize / 2} ${pet.perch[1] - petSize / 2}) scale(${petSize / 20})`}
          >
            <Path
              d={pet.path}
              fill="none"
              stroke={colors.offline}
              strokeWidth={lg ? 2.4 : 3.2}
              strokeLinejoin="round"
            />
          </G>
        );
      case "working": {
        // Still, working parks the pet in terracotta at the front of a dotted orbit.
        const arcs = ellipseArcs(pet.orbit);
        return (
          <>
            {ring ? null : (
              <G transform={`rotate(${pet.orbit.tilt} ${pet.orbit.cx} ${pet.orbit.cy})`}>
                <Path
                  d={arcs.front}
                  fill="none"
                  stroke={petColor}
                  strokeOpacity={0.75}
                  strokeWidth={1.6}
                  strokeDasharray="1 4"
                  strokeLinecap="round"
                />
              </G>
            )}
            <PetGlyph
              path={pet.path}
              at={pointOnEllipse(pet.orbit, 70)}
              size={petSize}
              fill={colors.working}
              cutout={colors.cutout}
              outline={metrics.petOutline}
            />
          </>
        );
      }
      default:
        return (
          <PetGlyph
            path={pet.path}
            at={pet.perch}
            size={petSize}
            fill={petColor}
            cutout={colors.cutout}
            outline={metrics.petOutline}
          />
        );
    }
  })();
  const guideBack =
    state === "working" && !ring ? (
      <G transform={`rotate(${pet.orbit.tilt} ${pet.orbit.cx} ${pet.orbit.cy})`}>
        <Path
          d={ellipseArcs(pet.orbit).back}
          fill="none"
          stroke={petColor}
          strokeOpacity={0.55}
          strokeWidth={1.6}
          strokeDasharray="1 4"
          strokeLinecap="round"
        />
      </G>
    ) : null;

  return {
    design,
    metrics,
    petColor,
    defs,
    back,
    rays,
    guideBack,
    body,
    stillWaves,
    waveCovers,
    cursor,
    stillSea,
    reflection,
    ringFront: ringArc("front"),
    statusPet,
  };
}

function StillDuet(props: {
  readonly creature: Extract<Creature, { kind: "duet" }>;
  readonly size: number;
  readonly state: DuetCreatureState;
}) {
  const colors = useStatusColors();
  const tier = creatureTier(props.size);
  const art = useDuetArt({ ...props.creature, tier, state: props.state, colors });
  const drawn = props.size * art.metrics.zoom;
  return (
    <Stage size={props.size} zoom={art.metrics.zoom}>
      <Svg
        width={drawn}
        height={drawn}
        viewBox="0 0 100 100"
        opacity={props.state === "offline" ? OFFLINE_OPACITY : 1}
      >
        {art.defs}
        {art.back}
        {art.rays}
        {art.guideBack}
        {art.body}
        {art.stillWaves}
        {art.cursor}
        {art.stillSea}
        {art.reflection}
        {art.ringFront}
        {art.statusPet}
      </Svg>
    </Stage>
  );
}

/** Chorus's still poses: the sky, clouds and wave, with its weather for each state. */
function useChorusArt(input: {
  readonly ink: string;
  readonly tier: CreatureTier;
  readonly state: DuetCreatureState;
  readonly colors: StatusColors;
}) {
  const id = svgId(useId());
  const { tier, state, colors } = input;
  const tone = chorusColors(input.ink);
  const lg = tier === "lg";
  const petSize = lg ? 15 : 19;
  const perch = chorusDesign.pet.perch;
  const flat = state === "failed" || state === "offline";
  const cloudLift = {
    far: state === "offline" ? -5 : state === "failed" ? -4 : 0,
    middle: state === "offline" ? -8 : state === "failed" ? -4 : 0,
    near: state === "offline" ? -10 : state === "failed" ? -4 : 0,
  };
  const skyDefs = (
    <Defs>
      <LinearGradient
        id={`${id}-sky`}
        gradientUnits="userSpaceOnUse"
        x1={20}
        y1={4}
        x2={70}
        y2={96}
      >
        <Stop offset={0} stopColor={tone.sky[0]} />
        <Stop offset={0.5} stopColor={tone.sky[1]} />
        <Stop offset={1} stopColor={tone.sky[2]} />
      </LinearGradient>
      <ClipPath id={`${id}-disc`}>
        <Circle cx={50} cy={50} r={50} />
      </ClipPath>
      {CHORUS_BANKS.map((name) => (
        <LinearGradient key={name} id={`${id}-${name}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset={0} stopColor={tone.crest[name]} />
          <Stop offset={0.55} stopColor={tone.base[name]} />
        </LinearGradient>
      ))}
    </Defs>
  );
  const sky = (
    <>
      <Rect width={100} height={100} fill={`url(#${id}-sky)`} />
      {lg
        ? chorusDesign.dots.map(([x, y], index) => (
            <Circle
              key={`${x}:${y}`}
              cx={x}
              cy={y}
              r={index % 3 ? 0.55 : 0.8}
              fill={tone.spark}
              opacity={index % 2 ? 0.55 : 0.85}
            />
          ))
        : null}
      {lg
        ? chorusDesign.sparks.map(([x, y, r]) => (
            <Path key={`${x}:${y}`} d={star4(x, y, r)} fill={tone.spark} opacity={0.9} />
          ))
        : null}
      {state === "offline" ? (
        <Path transform="translate(66 14) scale(.95)" d={chorusDesign.moon} fill={tone.moon} />
      ) : null}
    </>
  );
  const bank = (name: (typeof CHORUS_BANKS)[number]) => {
    const shape = chorusDesign.banks[name];
    return (
      <G key={name} transform={`translate(0 ${cloudLift[name]})`}>
        <Path d={shape.mass} fill={tone.base[name]} />
        {shape.puffs.map((puff) => (
          <Circle
            key={`${puff.cx}:${puff.cy}`}
            cx={puff.cx}
            cy={puff.cy}
            r={puff.r}
            fill={`url(#${id}-${name})`}
          />
        ))}
      </G>
    );
  };
  const waveWidth = lg ? 4.2 * 0.95 : 6 * 0.9;
  const stillWave = (
    <StillWave
      id={`${id}-wave`}
      wave={chorusDesign.wave}
      stroke={colors.white}
      width={waveWidth}
      fade={lg ? 7 : 4}
      flat={flat}
    />
  );
  const star = (fill: string, size: number) => (
    <PetGlyph path={chorusDesign.pet.path} at={perch} size={size} fill={fill} rotate={-8} />
  );
  const statusOverlay = (
    <>
      {state === "failed" || state === "offline" ? (
        <Rect
          width={100}
          height={100}
          fill={chorusDesign.night}
          opacity={state === "offline" ? 0.4 : 0.28}
        />
      ) : null}
      {state === "waiting" ? (
        star(colors.needs, petSize * 1.35)
      ) : state === "working" ? (
        star(colors.working, petSize * 1.1)
      ) : state === "offline" ? (
        <G
          transform={`translate(${perch[0] - petSize / 2} ${perch[1] - petSize / 2}) scale(${petSize / 20})`}
          opacity={0.8}
        >
          <Path d={chorusDesign.pet.path} fill="none" stroke={colors.offline} strokeWidth={2} />
        </G>
      ) : (
        <G opacity={state === "failed" ? 0.45 : 1}>{star(tone.spark, petSize)}</G>
      )}
    </>
  );
  const rim = (
    <>
      <Circle
        cx={50}
        cy={50}
        r={lg ? 49.2 : 48.6}
        fill="none"
        stroke={tone.rim}
        strokeOpacity={0.55}
        strokeWidth={lg ? 1.4 : 2.2}
      />
      {state === "failed" ? (
        <Path
          d={chorusDesign.failArc}
          fill="none"
          stroke={colors.failed}
          strokeWidth={lg ? 4 : 6}
          strokeLinecap="round"
        />
      ) : null}
    </>
  );
  return { id, tone, lg, petSize, waveWidth, skyDefs, sky, bank, stillWave, statusOverlay, rim };
}

function StillChorus(props: {
  readonly ink: string;
  readonly size: number;
  readonly state: DuetCreatureState;
}) {
  const colors = useStatusColors();
  const art = useChorusArt({
    ink: props.ink,
    tier: creatureTier(props.size),
    state: props.state,
    colors,
  });
  return (
    <Svg width={props.size} height={props.size} viewBox="0 0 100 100">
      {art.skyDefs}
      <G clipPath={`url(#${art.id}-disc)`} opacity={1}>
        {art.sky}
        {art.stillWave}
        {CHORUS_BANKS.map(art.bank)}
        {art.statusOverlay}
      </G>
      {art.rim}
    </Svg>
  );
}

/** Every state's still pose in one static SVG, for rows, headers and sheets. */
function StaticCreature(props: {
  readonly captain: CreatureCaptain;
  readonly size: number;
  readonly state: DuetCreatureState;
}) {
  const creature = creatureOf(props.captain, props.state);
  return creature.kind === "chorus" ? (
    <StillChorus ink={creature.ink} size={props.size} state={props.state} />
  ) : (
    <StillDuet creature={creature} size={props.size} state={props.state} />
  );
}

export function DuetCreature(props: {
  readonly captain: CreatureCaptain;
  readonly size: number;
  readonly state?: DuetCreatureState;
  readonly visible?: boolean;
  readonly animateInRoster?: boolean;
  readonly animateOnMount?: boolean;
  readonly glance?: number;
  readonly attention?: boolean;
  readonly completedRunId?: string | undefined;
  readonly archived?: boolean;
}) {
  const state = props.archived ? "idle" : (props.state ?? "idle");
  const allowed = useStatusMotionAllowed();
  const visible = allowed && (props.visible ?? true) && !props.archived && state !== "offline";
  const still = <StaticCreature captain={props.captain} size={props.size} state={state} />;
  const creature =
    props.state === undefined ? (
      still
    ) : (
      <CreatureReaction
        state={state}
        visible={visible}
        animateInRoster={props.animateInRoster ?? false}
        attention={props.attention ?? false}
        glance={props.glance ?? 0}
        size={props.size}
        completedRunId={props.completedRunId}
      >
        {still}
      </CreatureReaction>
    );
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={props.archived ? { opacity: 0.5 } : undefined}
    >
      {props.animateOnMount ? (
        <CreatureEntrance animate={visible}>{creature}</CreatureEntrance>
      ) : (
        creature
      )}
    </View>
  );
}

function CreatureEntrance(props: { readonly animate: boolean; readonly children: ReactNode }) {
  const progress = useSharedValue(props.animate ? 0 : 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the scale-in on the UI thread and cancels it when motion is disabled
  useEffect(() => {
    if (!props.animate) {
      progress.set(1);
      return;
    }
    progress.set(
      withTiming(1, { duration: 320, easing: statusMotionEase, reduceMotion: ReduceMotion.Never }),
    );
    return () => cancelAnimation(progress);
  }, [progress, props.animate]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.get(), [0, 1], [0.4, 1]),
    transform: [{ scale: interpolate(progress.get(), [0, 1], [0.82, 1]) }],
  }));
  return <Reanimated.View style={style}>{props.children}</Reanimated.View>;
}

const REACTION_MS = {
  nudge: 1600,
  attention: 1600,
  celebrate: 620,
  shiver: 420,
  glance: 520,
  working: 780,
} as const;
type Reaction = keyof typeof REACTION_MS;
const ATTENTION_STOPS = [0, 0.14, 0.28, 0.4, 0.56, 1];
const ATTENTION_LIFT = [0, -0.08, 0.01, -0.05, 0, 0];
const ATTENTION_SCALE = [1, 1.04, 0.99, 1.025, 1, 1];
const SHIVER_STOPS = [0, 0.2, 0.45, 0.7, 1];
const SHIVER_SHIFT = [0, -0.025, 0.025, -0.012, 0];
const calmEase = WorkletEasing.bezier(0.45, 0, 0.55, 1).factory();

function easeAttentionPhase(phase: number) {
  "worklet";
  for (let index = 1; index < ATTENTION_STOPS.length; index++) {
    const end = ATTENTION_STOPS[index]!;
    if (phase <= end) {
      const start = ATTENTION_STOPS[index - 1]!;
      return start + (end - start) * calmEase((phase - start) / (end - start));
    }
  }
  return 1;
}

/** One-shot reactions to visibility, interaction and status changes. */
function CreatureReaction(props: {
  readonly state: DuetCreatureState;
  readonly visible: boolean;
  readonly animateInRoster?: boolean;
  readonly attention: boolean;
  readonly glance: number;
  readonly completedRunId: string | undefined;
  readonly size: number;
  readonly children: ReactNode;
}) {
  const { state, visible, animateInRoster, attention, size, completedRunId, glance } = props;
  const previous = useRef<{
    state: DuetCreatureState;
    completedRunId: string | undefined;
    glance: number;
    visible: boolean;
    seen: boolean;
  } | null>(null);
  const reaction = useSharedValue<Reaction | null>(null);
  const progress = useSharedValue(1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs one UI-thread reaction at a time and stops it when the creature is hidden
  useEffect(() => {
    const before = previous.current;
    previous.current = {
      state,
      completedRunId,
      glance,
      visible,
      seen: visible || before?.seen === true,
    };
    if (!visible) return;

    const changed = before?.state !== state;
    const entered = before?.visible !== true;
    const reactToStatus = !before?.seen || (!entered && changed);
    let next: Reaction | undefined;
    if (state === "waiting" && reactToStatus) next = attention ? "attention" : "nudge";
    if (state === "failed" && reactToStatus) next = "shiver";
    if (state === "working" && animateInRoster && (entered || changed)) next = "working";
    if (state === "idle") {
      if (
        !entered &&
        before.state === "working" &&
        completedRunId !== undefined &&
        completedRunId !== before.completedRunId
      ) {
        next = "celebrate";
      } else if ((animateInRoster && entered) || (glance !== 0 && glance !== before?.glance)) {
        next = "glance";
      }
    }
    if (next === undefined) return;
    reaction.set(next);
    progress.set(0);
    progress.set(
      withTiming(1, {
        duration: REACTION_MS[next],
        reduceMotion: ReduceMotion.Never,
        easing: WorkletEasing.linear,
      }),
    );
    return () => {
      cancelAnimation(progress);
      progress.set(1);
    };
  }, [animateInRoster, attention, completedRunId, glance, progress, reaction, state, visible]);
  const style = useAnimatedStyle(() => {
    const phase = progress.get();
    let lift = 0;
    let shift = 0;
    let scale = 1;
    switch (reaction.get()) {
      case "nudge": {
        const cycle = phase >= 0.56 ? 1 : ((phase / 0.56) * 2) % 1;
        const amount = statusMotionEase.factory()(interpolate(cycle, [0, 0.4, 1], [0, 1, 0]));
        lift = -0.06 * amount;
        break;
      }
      case "attention": {
        const eased = easeAttentionPhase(phase);
        lift = interpolate(eased, ATTENTION_STOPS, ATTENTION_LIFT);
        scale = interpolate(eased, ATTENTION_STOPS, ATTENTION_SCALE);
        break;
      }
      case "celebrate": {
        const eased = statusMotionEase.factory()(phase);
        lift = interpolate(eased, [0, 0.4, 0.7, 1], [0, -0.08, 0.008, 0]);
        break;
      }
      case "shiver":
        shift = interpolate(calmEase(phase), SHIVER_STOPS, SHIVER_SHIFT);
        break;
      case "glance": {
        const amount = calmEase(interpolate(phase, [0, 0.38, 1], [0, 1, 0]));
        lift = -0.07 * amount;
        scale = 1 + 0.05 * amount;
        break;
      }
      case "working": {
        const amount = calmEase(interpolate(phase, [0, 0.36, 1], [0, 1, 0]));
        lift = -0.055 * amount;
        shift = 0.055 * amount;
        scale = 1 + 0.04 * amount;
        break;
      }
    }
    return { transform: [{ translateX: shift * size }, { translateY: lift * size }, { scale }] };
  });
  return <Reanimated.View style={style}>{props.children}</Reanimated.View>;
}

function layer(size: number) {
  return { position: "absolute", top: 0, left: 0, width: size, height: size } as const;
}

function nativeLoop(value: Animated.Value, duration: number, easing: (t: number) => number) {
  return Animated.loop(
    Animated.timing(value, { toValue: 1, duration, easing, useNativeDriver: true }),
  );
}

/** A wave strip rolling by one period inside its window; the window itself stays put. */
function RollingStrip(props: {
  readonly wave: CreatureWave;
  readonly unit: number;
  readonly progress: Animated.Value;
  readonly stroke: string;
  readonly width: number;
}) {
  const { wave, unit } = props;
  const strip = rollingWave(wave);
  const windowWidth = wave.w * unit;
  const stripWidth = (windowWidth * strip.stripWidth) / 100;
  const travel = (stripWidth * strip.roll) / 100;
  return (
    <View
      style={{
        position: "absolute",
        overflow: "hidden",
        left: wave.x * unit,
        top: wave.y * unit,
        width: windowWidth,
        height: wave.h * unit,
      }}
    >
      <Animated.View
        renderToHardwareTextureAndroid
        style={{
          width: stripWidth,
          height: wave.h * unit,
          transform: [
            {
              translateX: props.progress.interpolate({
                inputRange: [0, 1],
                outputRange: wave.rev ? [travel, 0] : [0, travel],
              }),
            },
          ],
        }}
      >
        <Svg
          width={stripWidth}
          height={wave.h * unit}
          viewBox={`0 0 ${strip.viewWidth} ${wave.h}`}
          preserveAspectRatio="none"
        >
          <Path
            d={strip.d}
            fill="none"
            stroke={props.stroke}
            strokeWidth={props.width}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** One copy of the orbiting pet: in front for the near half of the lap, behind for the far half. */
function OrbitingPet(props: {
  readonly half: "front" | "back";
  readonly stage: number;
  readonly progress: Animated.Value;
  readonly path: string;
  readonly fill: string;
  readonly cutout: string;
  readonly outline: number;
  readonly petSize: number;
  readonly orbit: (typeof captainCreatures)[DuetEmblem]["pet"]["orbit"];
}) {
  const unit = props.stage / 100;
  const stops = orbitStops(props.orbit);
  const inputRange = stops.map((stop) => stop.t);
  const front = props.half === "front";
  return (
    <Animated.View
      renderToHardwareTextureAndroid
      style={[
        layer(props.stage),
        {
          transformOrigin: `${props.orbit.cx}% ${props.orbit.cy}%`,
          opacity: props.progress.interpolate({
            inputRange: [0, 0.5, 0.5001, 1],
            outputRange: front ? [1, 1, 0, 0] : [0, 0, 1, 1],
          }),
          transform: [
            {
              translateX: props.progress.interpolate({
                inputRange,
                outputRange: stops.map((stop) => stop.dx * unit),
              }),
            },
            {
              translateY: props.progress.interpolate({
                inputRange,
                outputRange: stops.map((stop) => stop.dy * unit),
              }),
            },
            {
              scale: props.progress.interpolate({
                inputRange,
                outputRange: stops.map((stop) => stop.scale),
              }),
            },
          ],
        },
      ]}
    >
      <Svg width={props.stage} height={props.stage} viewBox="0 0 100 100">
        <PetGlyph
          path={props.path}
          at={[props.orbit.cx, props.orbit.cy]}
          size={props.petSize}
          fill={props.fill}
          cutout={props.cutout}
          outline={props.outline}
        />
      </Svg>
    </Animated.View>
  );
}

type Loop = readonly [Animated.Value, number, ((t: number) => number)?];

function useWorkingLoops(list: ReadonlyArray<Loop>) {
  // A moving creature's loops are fixed for its lifetime; its values are stable refs.
  const [loops] = useState(list);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the native-driver loops while working and stops them on cleanup
  useEffect(() => {
    const running = loops.map(([value, duration, easing]) =>
      nativeLoop(value, duration, easing ?? Easing.linear),
    );
    for (const loop of running) loop.start();
    return () => {
      for (const loop of running) loop.stop();
      for (const [value] of loops) value.setValue(0);
    };
  }, [loops]);
}

/**
 * A working Duet in layers the native driver moves by transform and opacity. Reanimated would
 * commit a shadow tree every frame on iOS here and drag any list scrolled beside it; see
 * docs/internals/16_performance-regressions.md.
 */
function MovingDuet(props: {
  readonly creature: Extract<Creature, { kind: "duet" }>;
  readonly size: number;
}) {
  const colors = useStatusColors();
  const tier = creatureTier(props.size);
  const art = useDuetArt({ ...props.creature, tier, state: "idle", colors });
  const { design, metrics } = art;
  const stage = props.size * metrics.zoom;
  const unit = stage / 100;
  const sea = "sea" in design ? design.sea : null;
  const wave = useAnimatedValue(0, { useNativeDriver: true });
  const seaRoll = useAnimatedValue(0, { useNativeDriver: true });
  const orbit = useAnimatedValue(0, { useNativeDriver: true });
  const rays = useAnimatedValue(0, { useNativeDriver: true });
  const cursor = useAnimatedValue(0, { useNativeDriver: true });
  useWorkingLoops([
    [wave, CREATURE_MOTION_MS.wave],
    [seaRoll, CREATURE_MOTION_MS.sea],
    [orbit, CREATURE_MOTION_MS.orbit],
    [rays, CREATURE_MOTION_MS.rays, swayEasing],
    [cursor, CREATURE_MOTION_MS.cursor],
  ]);
  const pet = (half: "front" | "back") => (
    <OrbitingPet
      half={half}
      stage={stage}
      progress={orbit}
      path={design.pet.path}
      fill={art.petColor}
      cutout={colors.cutout}
      outline={metrics.petOutline}
      petSize={metrics.pet}
      orbit={design.pet.orbit}
    />
  );
  return (
    <Stage size={props.size} zoom={metrics.zoom}>
      <View style={layer(stage)}>
        <Svg width={stage} height={stage} viewBox="0 0 100 100" style={layer(stage)}>
          {art.defs}
          {art.back}
        </Svg>
        {art.rays ? (
          <Animated.View
            renderToHardwareTextureAndroid
            style={[
              layer(stage),
              {
                transform: [
                  { scale: rays.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1.04] }) },
                ],
              },
            ]}
          >
            <Svg width={stage} height={stage} viewBox="0 0 100 100">
              {art.rays}
            </Svg>
          </Animated.View>
        ) : null}
        {pet("back")}
        <Svg width={stage} height={stage} viewBox="0 0 100 100" style={layer(stage)}>
          {art.defs}
          {art.body}
        </Svg>
        {design.waves.map((entry) => (
          <RollingStrip
            key={`${entry.x}:${entry.y}`}
            wave={entry}
            unit={unit}
            progress={wave}
            stroke={colors.white}
            width={metrics.wave}
          />
        ))}
        <Svg width={stage} height={stage} viewBox="0 0 100 100" style={layer(stage)}>
          {art.defs}
          {art.waveCovers}
          {art.reflection}
          {art.ringFront}
        </Svg>
        {art.cursor ? (
          <Animated.View
            style={[
              layer(stage),
              {
                opacity: cursor.interpolate({
                  inputRange: [0, 0.5, 0.5001, 1],
                  outputRange: [1, 1, 0, 0],
                }),
              },
            ]}
          >
            <Svg width={stage} height={stage} viewBox="0 0 100 100">
              {art.cursor}
            </Svg>
          </Animated.View>
        ) : null}
        {sea ? (
          <RollingStrip
            wave={sea}
            unit={unit}
            progress={seaRoll}
            stroke={colors.line}
            width={metrics.sea}
          />
        ) : null}
        {pet("front")}
      </View>
    </Stage>
  );
}

/** A working Chorus: the comet sweeps behind the clouds, two banks billow and the wave rolls. */
function MovingChorus(props: { readonly ink: string; readonly size: number }) {
  const colors = useStatusColors();
  const art = useChorusArt({
    ink: props.ink,
    tier: creatureTier(props.size),
    state: "idle",
    colors,
  });
  const { size } = props;
  const unit = size / 100;
  const comet = useAnimatedValue(0, { useNativeDriver: true });
  const wave = useAnimatedValue(0, { useNativeDriver: true });
  const near = useAnimatedValue(0, { useNativeDriver: true });
  const middle = useAnimatedValue(0, { useNativeDriver: true });
  useWorkingLoops([
    [comet, CREATURE_MOTION_MS.comet],
    [wave, CREATURE_MOTION_MS.wave],
    [near, CREATURE_MOTION_MS.billowNear, swayEasing],
    [middle, CREATURE_MOTION_MS.billowMiddle, swayEasing],
  ]);
  const cloud = (name: (typeof CHORUS_BANKS)[number], motion?: [Animated.Value, number]) => {
    const svg = (
      <Svg width={size} height={size} viewBox="0 0 100 100">
        {art.skyDefs}
        {art.bank(name)}
      </Svg>
    );
    return motion ? (
      <Animated.View
        key={name}
        renderToHardwareTextureAndroid
        style={[
          layer(size),
          {
            transform: [
              {
                translateX: motion[0].interpolate({
                  inputRange: [0, 1],
                  outputRange: [-motion[1] * unit, motion[1] * unit],
                }),
              },
            ],
          },
        ]}
      >
        {svg}
      </Animated.View>
    ) : (
      <View key={name} style={layer(size)}>
        {svg}
      </View>
    );
  };
  const petSize = art.petSize;
  return (
    <View style={{ width: size, height: size }}>
      <View style={[layer(size), { borderRadius: size / 2, overflow: "hidden" }]}>
        <Svg width={size} height={size} viewBox="0 0 100 100" style={layer(size)}>
          {art.skyDefs}
          {art.sky}
        </Svg>
        <Animated.View
          renderToHardwareTextureAndroid
          style={[
            layer(size),
            {
              transformOrigin: "50% 110%",
              opacity: comet.interpolate({
                inputRange: [0, 0.14, 0.86, 1],
                outputRange: [0, 1, 1, 0],
              }),
              transform: [
                {
                  rotate: comet.interpolate({
                    inputRange: [0, 1],
                    outputRange: ["-40deg", "40deg"],
                  }),
                },
              ],
            },
          ]}
        >
          <Svg width={size} height={size} viewBox="0 0 100 100">
            {art.lg ? (
              <Path d="M35 22.6Q44 22 50 22Q44 22 35 21.4Z" fill={art.tone.spark} opacity={0.45} />
            ) : null}
            <PetGlyph
              path={chorusDesign.pet.path}
              at={[50, 22]}
              size={petSize}
              fill={art.tone.spark}
            />
          </Svg>
        </Animated.View>
        <RollingStrip
          wave={chorusDesign.wave}
          unit={unit}
          progress={wave}
          stroke={colors.white}
          width={art.waveWidth}
        />
        {cloud("far")}
        {cloud("middle", [middle, 1.1])}
        {cloud("near", [near, 1.6])}
      </View>
      <Svg width={size} height={size} viewBox="0 0 100 100" style={layer(size)}>
        {art.rim}
      </Svg>
    </View>
  );
}

function MovingCreature(props: { readonly captain: CreatureCaptain; readonly size: number }) {
  const creature = creatureOf(props.captain, "working");
  return creature.kind === "chorus" ? (
    <MovingChorus ink={creature.ink} size={props.size} />
  ) : (
    <MovingDuet creature={creature} size={props.size} />
  );
}

const FLOATING_ORB_SIZE = 44;
const LIVE_PILL_HEIGHT = 28;
const LIVE_PILL_OVERLAP = 10;
/** The floating orb's height with its live pill, whether or not the pill shows. */
export const DUET_FLOATING_ORB_HEIGHT = FLOATING_ORB_SIZE + LIVE_PILL_HEIGHT - LIVE_PILL_OVERLAP;

/**
 * The floating creature over an open Duet conversation, with the live pill while the Duet works.
 * The one creature that loops, and only while this screen is focused, the app is active and Reduce
 * Motion is off; AGENTS.md forbids continuous animation anywhere else.
 */
export function DuetFloatingOrb(props: {
  readonly captain: CreatureCaptain;
  readonly state: DuetCreatureState;
  readonly live: string | null;
}) {
  const tokens = useDuetTokens();
  const focused = useIsFocused();
  const appActive = useAppActive();
  const reduceMotion = useReduceMotionEnabled();
  const moving = orbMoves({ state: props.state, focused, appActive, reduceMotion });
  return (
    <View pointerEvents="none" className="items-center">
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {moving && props.state === "working" ? (
          <MovingCreature captain={props.captain} size={FLOATING_ORB_SIZE} />
        ) : (
          <CreatureReaction
            state={props.state}
            visible={moving}
            attention
            glance={0}
            size={FLOATING_ORB_SIZE}
            completedRunId={undefined}
          >
            <StaticCreature captain={props.captain} size={FLOATING_ORB_SIZE} state={props.state} />
          </CreatureReaction>
        )}
      </View>
      {props.live ? <LivePill tokens={tokens} label={props.live} /> : null}
    </View>
  );
}

function LivePill(props: { readonly tokens: DuetTokens; readonly label: string }) {
  const { tokens } = props;
  return (
    <View
      className="justify-center rounded-full px-3"
      style={{
        height: LIVE_PILL_HEIGHT,
        marginTop: -LIVE_PILL_OVERLAP,
        borderWidth: 1,
        borderColor: tokens.panelBorder,
        backgroundColor: tokens.panel,
        boxShadow: tokens.panelShadow,
      }}
    >
      <Text style={{ color: tokens.foreground, fontSize: 13 }} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}
