# Night-sky motion

How the Duet emblems, the Chorus sky and the Solo moons move. This spec sits beside the
[night-sky art in PR #36](https://github.com/KldsSeeGhosts/fables/tree/3b4606cdaa65943ae7cad735296f749e5d077745/docs/design/night-sky). Where the two disagree, this file wins. In particular, it replaces
the art spec's "Emblems don't animate" and "Static: no twinkle" lines.

Mockup: [Fables night-sky motion](https://claude.ai/artifact/KSDDWriAZUtBnRkN5Y1iWD). It plays
every motion below at app sizes. Its source holds the exact keyframes, and the numbers here
come from it.

## Principles

- **Calm first.** Most of the screen is still most of the time. A Duet moves when its state
  changes or when you hover it. While it works, it runs one slow loop. Nothing idles except
  the open Duet profile and the Chorus sky.
- **Each emblem moves like its picture.** The lighthouse sweeps, the boat bobs, the lantern
  swings. There's no shared "bounce" that every emblem does.
- **Small sizes stay still.** At 18px and below, motion is noise. Those sizes only crossfade
  between states. The one exception is the gold "needs you" spark.
- **No repaints.** Each layer animates only `transform` (`translate`, `scale`, `rotate`) and
  `opacity`. Never animate filters, gradients, colours or path data.
- **Off-screen means off.** Loops run only while visible, while the window or app is in the
  foreground, and while reduced motion is off.

## Tokens

| Token       | Value                       | Use                                                                                           |
| ----------- | --------------------------- | --------------------------------------------------------------------------------------------- |
| `ease-out`  | `cubic-bezier(.2,.8,.2,1)`  | Signatures, state moments, entrances. The same curve as mobile's `statusMotionEase`.          |
| `ease-loop` | `cubic-bezier(.42,0,.58,1)` | Working and idle loops. The same curve as mobile's breathe ease.                              |
| Moment      | 240–420ms                   | Badge pop, nod, shiver, fades                                                                 |
| Signature   | 0.9–2.2s                    | One-shot per emblem                                                                           |
| Loop        | 3–10s per cycle             | Never faster than 1.8s for any repeating part                                                 |
| `u`         | emblem size ÷ 32            | Emblem distances are in viewBox units, so motion scales with the emblem. Moons use size ÷ 16. |
| `amp`       | 1, or 0.6 at 26–30px        | Multiplies every loop distance and angle                                                      |

## Size policy

| Size    | Where                                       | Loops                                                                     | One-shots                                            |
| ------- | ------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------- |
| 14–16px | Mentions, list rows, mini moons             | Only the waiting spark                                                    | 150ms fade on a state swap                           |
| 18–20px | Chat header, byline, picker chips           | None                                                                      | Crossfade. Picker chips play the signature on hover. |
| 26–28px | Sidebar rows, rail                          | Working loop at `amp` 0.6                                                 | Hover signature, nod, shiver, badge pop              |
| 40–56px | Solo cards, overview, profile, Chorus patch | Working loop. Idle repeat only for the open profile and the Chorus patch. | Signature on first appear and on hover               |
| 80–96px | Portrait, editor picker                     | The selected emblem repeats its signature every 14s                       | Hover                                                |

## Triggers

| Trigger                                    | What plays                                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| First appear (40px and up)                 | Signature, once per mount. Rows in a list don't play it on scroll.                                                      |
| Hover or focus (26px and up, picker chips) | Signature. Ignored while the working loop runs.                                                                         |
| Turn starts (Working)                      | Working loop starts from a phase offset (below).                                                                        |
| Turn ends                                  | The loop finishes its current cycle (capped at 2.6s), then rests. It doesn't snap. Mobile's hover settle does the same. |
| Needs you                                  | Gold badge pops (`scale` .4 → 1.12 → 1, 320ms). The emblem nods once (lifts 1.6u and back, 420ms).                      |
| Failed                                     | Shiver: `translate` x −0.9u, +0.9u, −0.4u, 0, over 380ms, linear                                                        |
| Offline                                    | Opacity .55 and saturation .25 over 400ms. Loops stop.                                                                  |
| Archived                                   | Opacity .5 and greyscale. No motion.                                                                                    |
| Idle repeat (open profile, Chorus patch)   | The signature, every 14s                                                                                                |

**Phase offset.** Hash the Duet id to a fraction of the loop and start there, so a sidebar full
of working Duets never moves in unison.

## Emblems

Each emblem's SVG (in `packages/client-runtime/src/state/nightSkyArt.ts`) is split into a few
stacked layers. Each layer is its own full-size `<svg viewBox="0 0 32 32">`, positioned
absolutely over the others, so its transform runs on the compositor. The origin is where the
layer scales or rotates from, in viewBox units (write it as a percentage of 32 in CSS). Layers
are listed bottom to top.

"Lap" below means a slide in from the side to rest: `translate` x ±1.8u → 0, over the
signature's length. "Twinkle" means a star's one-shot: `scale` 1 → .35 → 1.25 → 1 with a −35° to
+8° turn, 0.8–0.9s. "Glint" is the twinkle as a loop: still for 78% of the cycle, then one
twinkle. "Wink" is a star's opacity loop: 1 → .25 → 1 with a small swell at 70–90% of the
cycle.

### Horizon (Fleet)

Layers: `sun` (origin 14.5, 19.5), `wave-front` (16, 20.5), `wave-back` (13.4, 25.5),
`spark` (26, 7.5).

- **Sunrise, 1.4s.** The sun rises from 4u below with opacity 0 → 1 by 55%. The front wave laps
  in from the left and the back wave from the right. The spark twinkles at .55s.
- **Swell, 4.8s.** The waves sway sideways, ±1.1u and ±1u, half a cycle apart. The sun bobs
  .7u. The spark glints once per cycle.

### Orbit (Caelestia)

Layers: `ring-back`, `moonlet-back`, `planet`, `ring-front`, `moonlet-front`. Rings and the
planet don't move. Both moonlets start at (27.4, 7.6).

- **One lap, 2.2s, ease-loop.** Both moonlets follow the ring's ellipse: tilted −36.4°,
  semi-axes 14.16 and 4.5. Their scale goes .88 → 1.12 so the near side looks closer. The front
  copy shows for the first half of the lap and the back copy for the second, so the moonlet
  passes in front of the planet and then behind it. The mockup's `ob-path` keyframes sample the
  path every 1/12 of a lap.
- **Orbit, 10s, linear.** The same lap, repeating.

### Lit window

Layers: `pane`, `moon` (13, 12), `star-1` (20, 11), `star-2` (21, 21), `glow` (16, 18), `frame`.
`glow` is the pane shape filled warm `#f6cf8a`, opacity 0 at rest.

- **Lights on, 1.4s.** The glow flickers .42 → .14 → .46 in the first third, then fades out.
  The moon laps in. The stars twinkle at .4s and .65s.
- **Late night, 3.6s.** The glow breathes .14 ↔ .3. The stars wink on 5s and 6.5s cycles. The
  moon drifts ±.4u over 9s.

### Comet

Layers: `tail-outer` and `tail-inner` (both origin 21.6, 10.4, the head), `head`,
`spark` (8, 7), `dust-1` (27, 22), `dust-2` (25, 27).

- **Streak, 1.1s.** The head and tails fly in from (−3.4u, +3.4u). The tails grow from the head,
  `scale` .45 → 1. Opacity reaches 1 by 40%. The dust fades in at .55s and .7s. The spark
  twinkles at .3s.
- **Flight.** The tails flicker `scale` 1 ↔ 1.07 over 1.8s, half a cycle apart. The head bobs
  .35u over 3.6s. Each dust mote drifts (1.4u, 1.1u) and fades over 3.6s, the two half a cycle
  apart.

### Lighthouse

Layers: `beam-right` (origin 18.2, 11.4, the lamp's right edge), `beam-left` (13.8, 11.4, a
mirror of the right beam, opacity 0 at rest), `tower`, `lamp-glow` (16, 11.2, opacity 0 at
rest), `waves` (16, 28.5).

- **Sweep, 1.1s.** The right beam grows from the lamp, `scaleX` 0 → 1. The lamp glow flashes .8
  and fades over .8s. The waves lap in.
- **Beacon, 4.2s.** The right beam collapses to 0 by 22%. The left beam grows to full at 50%
  and collapses by 78%. The right beam returns by 100%. The lamp glow flashes .8 at 22% and 78%,
  as the beam faces you. The waves sway ±1u.

### Twin peaks

Layers: `moon` (23.5, 8.5), `peaks`, `spark` (4, 10.2).

- **Moonrise, 1.6s.** The moon rises from (−1u, +7u), behind the far peak, fading in by 50%.
  The spark twinkles at .9s.
- **Night drift, 8s.** The moon arcs from (−1.4u, +.6u) to (+.6u, 0) and back. The spark glints
  every 4s.

### Bloom

Layers: `stem` (16, 29), `leaves` (16, 22), `petals` (16, 11), `centre` (16, 11),
`centre-glow` (16, 11, `#fbe2a8`, opacity 0 at rest).

- **Open, 1.3s.** The petals go `scale` .5 → 1.07 → 1 while turning −30° → 0. The centre pops
  from 45%: 0 → 1.2 → 1. The leaves unfurl, `scale` .6 → 1, over 1s.
- **Sway, 5s.** The stem rocks ±3° about its base. The petals, centre and glow sway ±.7u and
  ±3° together. The leaves follow at half that. The centre glow pulses 0 → .85 over 2.5s.

### Lantern

Layers: `body` (the lantern and its cords), `glow` (`#f6b07a`, opacity 0 at rest), `ribs`,
`highlight`, `caps`. All pivot from the hook at (16, 2).

- **Swing, 1.8s.** A damped pendulum on every layer: 7°, −4.5°, 2.2°, −.8°, 0. The highlight
  flickers (opacity 1 → .55 → .95 → .7) twice.
- **Candle, 3.6s.** Every layer swings ±2.4°. The highlight flickers on a 1.8s cycle. The glow
  breathes .05 ↔ .3.

### Paper boat

Layers: `sail` and `hull` (both origin 16, 23, the waterline), `waves` (16, 27),
`spark` (26.5, 6.3).

- **Launch, 1.4s.** The boat drops from 4u above and settles with a damped bob: +.8u, −.4u,
  +.15u, 0. The waves lap in. The spark twinkles at .7s.
- **Sailing, 3.2s.** The boat bobs .7u and rolls ±3°. The waves sway ±1.6u, a quarter cycle
  behind. The spark glints every 6.4s.

### Open book

Layers: `page-left`, `page-right` and `cover` (all origin 16, 18, the spine), `line-1`
(origin 6.4, 14), `line-2` (6.4, 17.4), `line-3` (18.6, 14.5), `star` (16, 5.3). Each line's
origin is its left end.

- **Open, 1.4s.** The pages and cover spread from the spine, `scaleX` .3 → 1 over .9s. The
  lines ink in from their left ends, `scaleX` 0 → 1 over .4s, at .6s, .8s and 1s. The star
  rises 2.5u with `scale` .5 → 1 at .3s.
- **Writing, 5s.** The lines write themselves in order: line 1 over 0–18% of the cycle, line 2
  over 20–38%, line 3 over 40–58%. They hold until 84% and fade out by 94%. The star bobs .7u
  over 2.5s.

The art spec suggests this emblem for Fables itself.

### Moth

Layers: `wings-upper`, `wings-lower` and `body`, all origin (16, 16).

- **Flutter, .9s.** The wings beat twice, `scaleX` 1 → .45 → 1 → .55 → 1, with the lower pair
  40ms behind. The whole moth lifts 1.1u and settles.
- **Circling the light.** The wings beat twice at the start of each 3s cycle and rest for the
  remaining three quarters. The whole moth drifts in a figure-eight over 6s: ±.9u across, up to
  .6u up, ±4° tilt.

### Telescope

Layers: `legs`, `tube` (origin at the mount), `star`.

- **Sighting, 1.4s.** The tube swings down from 14° and settles. The star twinkles at .8s.
- **Scanning, 6s.** The tube sweeps −2.5° to +2°. The star glints once per cycle.

### Radio tower

Layers: `tower`, `waves-inner`, `waves-outer`, `beacon`, `beacon-glow` (opacity 0 at rest).

- **Broadcast, .9s.** The waves grow from the beacon, the outer one .25s behind. The beacon
  glow flashes .9 and fades.
- **On air, 3s.** The two waves pulse outward in turn. The beacon flashes at 10% of the cycle.

### Campfire

Layers: `logs`, `flame-outer` and `flame-inner` (both origin at the logs), `ember-1`, `ember-2`.

- **Kindle, 1.1s.** The flames grow from .3 with a small overshoot, the inner one .15s
  behind. The embers rise in at .5s and .7s.
- **Burning, 1.8s.** The flames flicker taller in turn. Each ember rises 5.5u and fades, on 3.6s
  and 4.4s cycles.

### Hot-air balloon

Layers: `envelope`, `burner` (opacity 0 at rest), `basket`. The stage moves as a whole.

- **Lift-off, 1.4s.** The balloon rises from 4u below. The burner flares at .6s.
- **Drifting, 5.2s.** The balloon drifts ±.8u with a ±1.5° tilt. The burner flares at the
  start of each 2.6s cycle.

### Rocket

Layers: `flame` (origin at the nozzle), `ship`, `spark`.

- **Launch, 1.3s.** The ship and flame rise from 5u below, overshoot 1u and settle. The flame
  stretches to 1.25 on the way up.
- **Cruising, 1.8s.** The flame flickers to 1.15. The spark glints every 4.8s.

### Quill

Layers: `pot`, `feather` (origin at the nib), `spark`.

- **Dip, 1.3s.** The quill drops 4u into the pot, tilts and settles. The spark twinkles at .9s.
- **Writing, 4s.** The quill lifts .4u and rocks −4° to +3°.

### Record

Layers: `disc`, `sheen` and `label` (both origin at the spindle), `arm` (origin at its pivot).

- **Needle drop, 1.6s.** The arm swings in from −22°. The sheen and label turn once.
- **Playing.** The sheen and label turn once every 4s, linear. The arm drifts 1.5° over 8s.

### Die

Layers: `cube`, `spark`. The stage moves as a whole.

- **Roll, 1.2s.** The die drops 5u while turning from −90°, bounces and settles.
- **Rattle, 4.8s.** A quick hop and tilt at the start of each cycle, then rest.

### Teacup

Layers: `saucer`, `cup`, `steam-1`, `steam-2`.

- **Pour, 1.2s.** The steam rises in at .2s and .45s.
- **Steeping.** Each steam curl rises 3.5u and fades, on 3.6s and 4.2s cycles.

### Owl

Layers: `body`, `eyes`, `lids` (opacity 0 at rest). The stage tilts as a whole.

- **Hoot, 1.4s.** The owl tilts −8° and +4°. The lids blink once.
- **Watching, 6s.** The owl tilts ±2°. The lids blink every 4.4s.

### Sleeping cat

Layers: `cushion`, `body`, `tail` (origin at its base), `spark`.

- **Stretch, 1.2s.** The body swells to 1.06 tall. The tail flicks −14° and +6°.
- **Napping, 3.6s.** The body breathes. The tail flicks once every 7s.

### Paint palette

Layers: `board`, `blob-1`, `blob-2`, `blob-3`.

- **Mixing, .9s.** The board turns in from −12°. The three dabs pop in from 0, .15s apart.
- **Painting, 4.8s.** Each dab swells to 1.18 in turn.

### Night TV

Layers: `antenna` (origin at its base), `set`, `picture`, `glow` (opacity 0 at rest).

- **Switch on, 1s.** The picture opens from a thin line, like an old tube. The glow flashes .6
  and fades. The antenna wobbles.
- **Late show, 3.6s.** The glow breathes .08 ↔ .22. The antenna rocks ±3° over 6s.

### Mushroom

Layers: `stem`, `cap` (origin at the gills), `cap-glow` (opacity 0 at rest), `spore-1`,
`spore-2`.

- **Sprout, 1s.** The cap grows from .3 tall with an overshoot. The spores twinkle at .5s and
  .7s.
- **Glowing, 4.4s.** The cap glow breathes 0 ↔ .3. The spores rise and fade on 4s and 5.2s
  cycles.

### Firefly jar

Layers: `jar`, `fly-1` to `fly-4`.

- **Catch, .9s.** The fireflies fade in one by one, .2s apart.
- **Blinking.** Each firefly rests at .35 and flashes once per cycle, on 3.6–4.6s cycles at
  different points.

### Whale

Layers: `spout` (origin at the blowhole), `body`.

- **Surface, 1.2s.** The whale rises 3u. The spout shoots up at .6s.
- **Swimming, 4.8s.** The whale bobs .6u. The spout puffs at 70% of each cycle.

### Cactus

Layers: `ground`, `cactus` (origin at the ground), `flower`, `star`.

- **Grow, 1s.** The cactus grows from .4 tall. The flower pops in at .6s. The star twinkles.
- **Desert night.** The flower swells once every 4.8s. The star winks on a 5.2s cycle.

### Tent

Layers: `tent` (origin at the ground), `glow` (opacity 0 at rest), `spark`.

- **Pitch, .9s.** The tent rises from .3 tall. The doorway glow flashes at .4s.
- **Camping, 4s.** The glow breathes 0 ↔ .45. The spark glints every 5.6s.

### Cottage

Layers: `smoke-1`, `smoke-2`, `house`, `window-glow` (opacity 0 at rest).

- **Home, .8s.** The house settles 2u. The window lights at .4s. The smoke rises in after.
- **Evening, 5s.** The window glow breathes 0 ↔ .5. The smoke curls rise and fade on 4s and
  4.6s cycles.

### Key

Layers: `key`, `spark`.

- **Unlock, 1s.** The key turns in from −70° at .7 scale and settles past 6°.
- **Turning, 6s.** At 70% of each cycle the key turns 12° and back. The spark glints.

### Hourglass

Layers: `glass`, `sand-top` (origin at the neck), `stream`, `sand-bottom` (origin at the base),
`frame`. The stage turns as a whole.

- **Flip, 1.1s.** The hourglass turns over from 180°.
- **Running, 8s.** The top sand drains to .35 while the bottom fills from .5. The stream
  flickers.

### Heart

Layers: `heart`, `pulse` (origin at its left end).

- **Beat, .9s.** The heart pops from .5 to 1.12 and settles. The pulse line draws in at .4s.
- **Heartbeat, 2.4s.** Two beats, 1.07 then 1.04, then rest.

### Umbrella

Layers: `drop-1` to `drop-3`, `handle`, `canopy`.

- **Open, .9s.** The canopy opens from .25 wide. The drops fall in from 4u above.
- **Rain, 2.4s.** The canopy rocks ±2° over 5.2s. Each drop falls 4u and fades, a third of a
  cycle apart.

### Snow globe

Layers: `globe`, `snow`, `base`, `shine`. The stage shakes as a whole.

- **Shake, .9s.** The globe rocks −8°, +7°, −3°. The snow falls in from 3u above.
- **Settling, 6s.** The snow drifts 1u down and back.

### Gem

Layers: `gem`, `shine`, `spark`.

- **Drop, 1s.** The gem falls 4u while turning from −12°. The shine flashes at .5s.
- **Sparkle, 3.6s.** The shine breathes 1 ↔ .4. The spark glints every 5.2s.

### Headphones

Layers: `note`, `phones`.

- **Put on, .8s.** The headphones pop in from .6. The note rises 3u at .4s.
- **Listening, 1.8s.** The headphones pulse to 1.03 on the beat. The note bobs and rocks over
  3.6s.

### Camera

Layers: `flash-glow` (opacity 0 at rest), `body`, `glint`.

- **Snap, .8s.** The camera pops in from .7. The flash fires at .5s.
- **Shooting, 7s.** The flash fires at 82% of each cycle. The lens glint breathes.

### Gamepad

Layers: `pad`, `btn-a`, `btn-b`.

- **Pick up, .9s.** The pad turns in from −14°. The buttons pop in at .45s and .6s.
- **Playing, 2.4s.** Each button presses to .75 in turn.

### Knight

Layers: `base`, `knight` (origin at its base), `spark`.

- **Move, 1s.** The knight drops 5u while turning from −12° and lands.
- **Thinking, 6s.** Halfway through each cycle the knight hops 1u with a −4° tilt.

### Sprout

Layers: `stem` (origin at the soil), `leaf-left` and `leaf-right` (origin at the stem), `pot`.

- **Grow, 1.2s.** The stem grows from the soil. The leaves unfold at .35s and .5s.
- **Breeze, 4.8s.** The leaves sway 5° and −4°.

### Ramen

Layers: `steam-1`, `steam-2`, `sticks`, `bowl`.

- **Slurp, 1s.** The chopsticks lift 1.6u and settle. The steam rises in at .3s and .5s.
- **Simmering.** The steam curls rise and fade on 3.8s and 4.4s cycles. The chopsticks lift .6u
  over 6s.

### Torii gate

Layers: `moon`, `gate`, `petal`.

- **Moonrise, 1.3s.** The moon rises 5u behind the gate. A petal drifts in.
- **Petals, 7s.** A petal falls across the gate, turning, and fades.

### Koi

Layers: `ripple`, `fish`.

- **Swim in, 1.2s.** The koi swims in from 6u left. The ripples spread in at .4s.
- **Gliding, 4s.** The koi rocks ±3° and bobs .3u. The ripples widen to 1.12.

### Anchor

Layers: `anchor` (origin at the ring), `spark`.

- **Drop, 1.2s.** The anchor falls 6u and swings 10°, −4°.
- **Moored, 5.6s.** The anchor swings ±4°. The spark glints.

### Bell

Layers: `rings`, `clapper` and `bell` (both origin at the hanger).

- **Ring, 1.2s.** The bell swings −16°, +11°, −5°. The clapper follows with a lag. The ring
  marks flash in.
- **Chiming, 6s.** At 72% of each cycle the bell rings once and the ring marks flash.

### Letter

Layers: `envelope`, `seal`, `spark`.

- **Delivered, .9s.** The envelope rises 4u. The seal pops in at .5s.
- **Waiting, 4.8s.** The envelope and seal bob .5u. The spark glints.

### Light bulb

Layers: `rays` and `glow` (opacity 0 at rest), `bulb`, `base`.

- **Idea, 1s.** The glow flickers on twice and fades. The rays flash.
- **Thinking, 3.6s.** The glow breathes 0 ↔ .35 and the rays 0 ↔ .7.

### UFO

Layers: `beam` (origin at the saucer), `saucer`, `lights`.

- **Arrival, 1.1s.** The saucer drops 6u while turning from −12°. The beam extends at .6s.
- **Hovering, 4.4s.** The saucer and lights bob and tilt ±2°. The beam breathes.

### Potion

Layers: `flask`, `liquid` (origin at its surface), `bubble-1`, `bubble-2`.

- **Brew, 1.1s.** The liquid sloshes −12°, +8°, −3°. The bubbles rise in.
- **Bubbling.** The liquid rocks ±3° over 5.2s. The bubbles rise and fade on 3.4s and 4.2s
  cycles.

### Night sky (Chorus)

Layers: `sky` (the disc and hills), `star-1` (9, 8.5), `star-2` (23, 6.5), `star-3` (25.5, 12),
`sparkle` (11.5, 6.2), `smile` (16.9, 13.4).

- **Hum, 1.6s.** The smile opens like a sung note: `scaleY` 1 → 1.6 → .9 → 1.45 → 1. The stars
  twinkle in turn at 0s, .25s and .5s. The sparkle twinkles at .15s.
- **Routing.** The hum repeats every 3.2s while Chorus is routing work.
- **Idle.** The three stars wink on 7s, 9s and 11s cycles, starting at different points.

## Chorus sky patch

The patch in the sidebar (268×112, 8 stars):

| Moment                        | Motion                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Idle                          | Three of the eight stars wink: .45 → .12 → .95 → .45, on 7s, 9s and 11s cycles. The emblem hums every 14s.      |
| Chorus routes work or answers | A shooting star crosses the patch, .9s, ease-out: from 30% to full length, fading in by 25% and out by the end. |
| Count appears or changes      | The gold count badge pops, `scale` .4 → 1.12 → 1, 320ms.                                                        |
| Offline                       | The stars dim to .18 over 600ms. The emblem greys. All motion stops.                                            |
| Back online                   | The stars return left to right, 60ms apart.                                                                     |

## Solo moons

A moon keeps its provider tone and changes phase. Each phase is its own stack of layers. A
phase change fades the old stack out over 300ms while the new stack plays its entrance.

| Phase            | Entrance                                                                                                                                                 | Loop                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Queued           | Fades in over 400ms.                                                                                                                                     | None                                                                                                                                        |
| Working          | Moonrise, .7s: the lit half slides in from the right (1.2u) and fades in. The terminator ellipse grows `scaleX` 0 → .53.                                 | From 24px up, the terminator breathes `scaleX` .53 ↔ .74 over 3.6s. At 56px, one of the disc's stars winks every 6s.                        |
| Waiting          | The gold crescent turns in (−30° → 0, `scale` .8 → 1). The spark pops in from 30%: 0 → 1.35 → 1.                                                         | The spark glints every 2.8s, at every size. This is the one loop that runs below 18px. From 24px up, the crescent also rocks ±4° over 5.6s. |
| Done             | Waxes to full: the terminator `scaleX` .53 → 1 over .55s, then crossfades to the full moon. A rim glint turns in, and the moon settles from `scale` 1.1. | None                                                                                                                                        |
| Failed           | The eclipse disc slides in from the left (13u) over .6s. The red ring fades in at .5s. A shiver plays at .9s.                                            | None                                                                                                                                        |
| Stopped, offline | Fades to 50% opacity over 300ms.                                                                                                                         | None                                                                                                                                        |

Keep the entrance and the loop as two separate animations on the same layer, listed together,
so that adding the loop doesn't cancel the entrance. For example:
`animation: moonrise .7s ease-out both, breathe 3.6s ease-loop .7s infinite`.

## Reduced motion

With `prefers-reduced-motion: reduce` on web, or Reduce Motion on mobile:

- No loops, signatures, idle repeats, nods, shivers or shooting stars.
- Every state change is a 150ms opacity crossfade. The badge appears without its pop.
- The waiting spark is drawn still. Gold still says "needs you".

Forced colours (`forced-colors: active`) follow the same rules.

## Performance

- Web loops use the existing pattern: each animated element sets
  `animation-play-state: var(--visible-animation-state, paused)` and is registered with
  `observeVisibleAnimation` from `apps/web/src/lib/visibleAnimation.ts`. That already pauses
  for off-screen elements, hidden tabs and reduced motion.
- Animate the layer's outer `<svg>` element, never shapes inside it. Transforms on shapes
  inside an SVG repaint the SVG every frame.
- One-shots end with `animation-fill-mode: both`, then remove their class so nothing keeps
  running.
- On mobile, row-size emblems keep the whole-emblem hover and glance in `DuetEmblemMotion.tsx`.
  The layered loops run only at 40px and up. They drive layer transforms from the shared 30 Hz
  clock (`useRepeatingStatusProgress` in `apps/mobile/src/lib/status-motion.ts`), so all
  working emblems update in one batch. Don't add a `withRepeat` per layer. See
  [16_performance-regressions.md](../../internals/16_performance-regressions.md).
- Check a sidebar with every Duet working against the wire and frame budgets in that doc
  before shipping.

## Where it goes

### Web (`ksg/dev`)

| Component                                                                                                                                             | Size                   | Motion                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/src/components/captains/CaptainAvatar.tsx`                                                                                                  | All emblem sizes       | Becomes the layered stage. It takes the emblem, state and size, applies the size policy, and owns the badge, nod, shiver and settle. It replaces today's single `<img>`. |
| `packages/client-runtime/src/state/nightSkyArt.ts`                                                                                                    | n/a                    | Gains a layer list per emblem (name, origin, SVG body) next to the whole SVG. Keep the whole SVG for places that never animate.                                          |
| `CaptainsShelf.tsx`, Duet row (`size="sidebar"`, 28)                                                                                                  | 28                     | Working loop at `amp` .6, hover signature, needs-you badge and nod, failed shiver                                                                                        |
| `CaptainsShelf.tsx`, Chorus sky patch (`data-chorus-sky`)                                                                                             | 56 and the patch       | Chorus sky patch table above                                                                                                                                             |
| `CaptainsShelf.tsx`, mini moons                                                                                                                       | 14                     | Fade on swap, waiting spark                                                                                                                                              |
| `DuetSidebar.tsx`, profile header (PR 37)                                                                                                             | 34                     | Working loop at `amp` .6. Signature on open.                                                                                                                             |
| `DuetSidebar.tsx`, Chorus fleet rows (PR 37)                                                                                                          | 22                     | Crossfade only                                                                                                                                                           |
| `CaptainHeaderHero.tsx`, hero                                                                                                                         | 44                     | Signature on appear and hover, working loop                                                                                                                              |
| `CaptainHeaderHero.tsx`, header and rename                                                                                                            | 16–18                  | Crossfade only                                                                                                                                                           |
| `ChatHero.tsx`                                                                                                                                        | 44–56                  | Signature on appear. Idle repeat when it's the open Duet's profile.                                                                                                      |
| `CaptainsInbox.tsx`                                                                                                                                   | 44                     | Signature on appear, working loop                                                                                                                                        |
| `CaptainEditorDialog.tsx`                                                                                                                             | 80 portrait, 20 picker | The selected emblem repeats its signature. Picker chips play it on hover.                                                                                                |
| `ChatHeader.tsx`, `DuetHeaderTitle.tsx`, `MorningBriefs.tsx`, `ThreadContextChip.tsx`, `ComposerCommandMenu.tsx`, `ComposerPendingUserInputPanel.tsx` | 16–20                  | Crossfade only                                                                                                                                                           |
| `apps/web/src/components/chat/SoloMoon.tsx`                                                                                                           | All moon sizes         | Becomes the phase stack with entrances and loops                                                                                                                         |
| `DuetSoloRow.tsx`                                                                                                                                     | 40, disc               | Entrances, working breath, waiting rock                                                                                                                                  |
| `SoloPaneHeader.tsx`                                                                                                                                  | 56, disc               | As above, plus the disc star wink                                                                                                                                        |
| `CaptainsOverviewTasks.tsx`, `V2LifecycleRow.tsx`                                                                                                     | 24–28                  | Entrances, working breath, waiting rock                                                                                                                                  |
| `TimelineAssistantRows.tsx`, `SoloRequestStrip.tsx`, `SurfaceTabIcon.tsx`                                                                             | 14–22                  | Fade on swap, waiting spark                                                                                                                                              |

### Mobile (PR 38)

| Component                                                   | Size                        | Motion                                                                                                                                    |
| ----------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/mobile/src/features/captains/DuetCreature.tsx`        | All                         | Draws the layer stack with one `SvgXml` per layer at 40px and up, and the whole emblem below that                                         |
| `DuetEmblemMotion.tsx`                                      | All                         | Keeps the hover, settle and glance for rows. At 40px and up, it drives the layer loops and signatures instead of moving the whole emblem. |
| `DuetHomeSection.tsx`                                       | 44–48                       | Signature on glance, working loop                                                                                                         |
| `apps/mobile/src/features/threads/DuetConversationHero.tsx` | Hero                        | Signature on enter (`glanceOnEnter`), working loop                                                                                        |
| `DuetBriefBody.tsx`                                         | 34 profile row, 56 portrait | Hover on the row. The portrait gets the signature on enter and the idle repeat.                                                           |
| `CaptainCreateSheet.tsx`                                    | Picker                      | The selected emblem repeats its signature                                                                                                 |
| `apps/mobile/src/features/captains/SoloMoon.tsx`            | All                         | Phase stack, as on web                                                                                                                    |
| `CaptainOverviewTasks.tsx`, `CaptainTasksSheet.tsx`         | 28, disc                    | Entrances, working breath, waiting rock                                                                                                   |
| `SubagentRow.tsx`, `AssistantByline.tsx`                    | 16–22                       | Fade on swap, waiting spark                                                                                                               |

## Production mapping

The reference above is PR #39 at `2f5815abf1b4fd965d62731d3e985d66f5022132`.
The production work starts at `b89de09c6def3eab28d290a8ed542c781d309003`, which has
the integrated #36–#38 clients and the shipped iOS sidebar and chat hover.

- Web and Electron share `CaptainAvatar` and `SoloMoon`. The emblem stage uses Web Animations
  for compositor transforms and opacity and registers with the existing visibility observer.
  It releases animations when the art leaves the viewport or the window loses focus and
  restarts a working loop at its Duet's phase offset when it returns.
- The desktop profile header is 34px and opens with a signature. The 22px fleet rows use
  the small treatment. The editor's picker chips respond to pointer and keyboard focus.
  Existing badge and screen reader labels still carry status.
- Native Home uses the designated art loops at 44 and 48 points, and idle rows play their
  signature on press. At the end of a turn, native blends the current layer poses to rest
  over 420ms. The 32-point chat emblem and 34-point lineage row use the shipped whole-emblem
  hover and entry lift. The 56-point profile and 72-point editor portraits use layered motion.
- Native Chorus uses the existing compact medallion dimensions. The sky, shooting star
  and count fit inside that layout. Both clients infer routing and answers from the existing
  activity status; native can also distinguish successive run IDs in the Home row.
- The native task sheet's Solo icon uses the same 28-point disc as the overview.
  Transcript Solo cards use their existing 40-point disc and feed viewability. Assistant
  bylines use the static completed phase.
- Orbit's static ring angle comes from #36. The moonlet lap uses the #39 path.
