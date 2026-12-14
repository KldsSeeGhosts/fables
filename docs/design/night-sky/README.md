# Night sky: Chorus, Duet emblems, Solo moons and shared chat bubbles

This is a spec for the design work Ermin picked from the calmer redesign mockup. It covers four pieces:

- Chorus sitting in a small patch of night sky.
- Duets drawn as small night-lit worlds.
- Solos drawn as moons on a night-sky disc.
- One bubble style shared by Duets and threads.

It ships art and a spec only. No app code changes.

The SVGs in this folder are the source art. Each section names the current `ksg/dev` code it replaces. Values are for the default dark theme unless a light value is given.

## 1. Chorus in a patch of night sky

![Chorus at the top of the sidebar](images/chorus-sidebar.png)
![Chorus states](images/chorus-states.png)

Chorus leads the sidebar, above the Duets. It never shows a status line in words. A small corner badge carries the state, and the tooltip names the machine.

**Sky patch**

| Part | Value |
| --- | --- |
| Box | Full sidebar width minus 10px each side, 112px tall, 14px radius, `overflow: hidden` |
| Glow | `radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, <sky> 15%, transparent) 0%, transparent 70%)`, with `<sky>` = `#aaa4f6` dark and `#4f48b5` light |
| Stars | 8 dots, radius 0.6 to 1px, filled with the foreground colour. Opacity is .45 when connected and .18 when not. Positions are in [`chorus-sky.svg`](chorus-sky.svg) (viewBox 268×112, `preserveAspectRatio="none"`). Static: no twinkle. |
| Emblem | [`emblems/night-sky.svg`](emblems/night-sky.svg) at 56px, centred, 10px from the top |
| Label | "Chorus", 13.5px, weight 600, 6px under the emblem. Foreground when connected, the dim foreground when not. |

**States**

| `FleetChorusState` | Emblem | Badge (18px circle, bottom right, offset −3px, 2px ring in the sidebar colour) | Click |
| --- | --- | --- | --- |
| `ready`, nothing waiting | Full colour | None | Opens Chorus |
| `ready`, N Duets need you | Full colour | Gold (`#e9be6b`) count, 11px weight 600, dark text | Opens Chorus |
| `offline` | Dimmed: `opacity: .55; filter: saturate(.25)` | Unplugged plug icon, 11px, dim foreground on the sidebar colour, 1.5px hairline ring | Disabled |
| `too_old`, `unconfigured`, `setting_up`, `conflict` | Dimmed | Not in the mockup. Suggested: the same badge with a `!` in the warning colour | Opens the fix (Settings) |

The tooltip keeps today's wording from `fleetChorusStateLabel` and names the home machine, for example "Chorus runs on Mac Studio".

**Where it goes on `ksg/dev`**

- `apps/web/src/components/captains/CaptainsShelf.tsx`: the Chorus row (`data-fleet-chorus`, `isChorus`) becomes this sky patch above the Duet list. The `fleetChorusStateLabel` status line moves into the tooltip.
- `apps/web/src/components/captains/CaptainAvatar.tsx`: `ChorusCreature`, when `kind === "chorus"`, is replaced by the night-sky emblem. `CaptainAvatar.css` loses the Chorus creature styles.
- `apps/web/src/components/captains/DuetSidebar.tsx`: `ChorusStatus` on the Chorus profile can keep its words, because that is the profile page, not the sidebar.
- `apps/mobile/src/features/captains/DuetCreature.tsx`: mobile draws the same emblem. The sky patch is a web and desktop sidebar element; mobile needs a decision.

## 2. Duet emblems

![Duet emblems](images/emblems.png)

Each emblem is a flat, warm miniature of a night-lit place. The style rules:

- 2 to 4 colours.
- No outline.
- At most one sparkle.
- Drawn on a 32×32 viewBox.
- Readable at 14px and holding up at 96px.

Fleet (horizon), Caelestia (orbit) and Chorus (night sky) are kept from today. The other five are redrawn, and three are new.

| File | Current `DuetEmblem` key | Status |
| --- | --- | --- |
| [`horizon.svg`](emblems/horizon.svg) | `horizon` | Kept, tightened |
| [`orbit.svg`](emblems/orbit.svg) | `orbit` | Kept, tightened |
| [`night-sky.svg`](emblems/night-sky.svg) | Chorus creature | Kept, Chorus only |
| [`lit-window.svg`](emblems/lit-window.svg) | `terminal` | Replaces Zigzag |
| [`comet.svg`](emblems/comet.svg) | `sunburst` | Replaces Ripple |
| [`lighthouse.svg`](emblems/lighthouse.svg) | `prism` | Replaces Prism |
| [`twin-peaks.svg`](emblems/twin-peaks.svg) | `twin-arcs` | Replaces Twin wave |
| [`bloom.svg`](emblems/bloom.svg) | `heart-wave` | Replaces Heart wave |
| [`lantern.svg`](emblems/lantern.svg) | `orb` | Replaces Wave orb |
| [`paper-boat.svg`](emblems/paper-boat.svg) | none | New |
| [`open-book.svg`](emblems/open-book.svg) | none | New, suggested for Fables itself |
| [`moth.svg`](emblems/moth.svg) | none | New |

**Sizes in use**

| Size | Where |
| --- | --- |
| 14px | Inline mentions |
| 18px | Chat header, assistant byline |
| 26 to 28px | Sidebar Duet rows, collapsed rail |
| 56px | Overview grid, Chorus patch |
| 96px | Editor picker |

**States.** Emblems don't animate:

- Offline: dimmed the same way as Chorus.
- Needs you: an 18px gold count badge on the emblem's bottom left. The row also says "Needs you" in gold.
- Working: shown by the row's status text and the Solo moons under the title.
- Archived: keeps today's `opacity-50 grayscale`.

**Where it goes on `ksg/dev`**

- `packages/client-runtime/src/state/captainPalette.ts`: `DuetEmblem` and `DUET_EMBLEM_ORDER`.
  - Keep the existing keys so stored avatars need no migration. Only their art changes (`orb` draws the lantern, and so on, per the table).
  - Add `paper-boat`, `open-book` and `moth` as new keys.
  - A Duet's emblem is stored as a contract shape (`avatar.preset`) through `DUET_PICKER.emblems`. Eight of the 13 picker shapes are used today. Map the three new emblems to free ones (`cloud`, `pebble`, `drop`, `pill` or `gear`), so no contract change is needed.
- `packages/client-runtime/src/state/captainCreatures.ts`, `apps/web/src/components/captains/CaptainAvatar.tsx` and `CaptainAvatar.css`: the layered, animated creature stage is replaced by one static SVG per emblem. That also removes the per-pose animation cost.
- **Palettes: the picker is removed** (decided Dec 5). Each emblem carries its own colours, so a Duet is chosen by emblem alone.
  - **Pickers.** Remove the palette choice from `CaptainEditorDialog.tsx`, the palette menu in `CaptainHeaderHero.tsx` (the `PaletteIcon` dropdown) and the mobile `CaptainCreateSheet.tsx`.
  - **Labels.** Drop `labels.palettes` and its translations.
  - **Saved Duets.** Nothing to migrate. Every saved Duet keeps its emblem and simply draws in the new art, and its stored colour stops showing.
  - **Leave the stored fields alone.** Keep `avatar.palette` and `avatar.color` in `@t3tools/contracts` (`captainIdentity.ts`) and the server's merge in `CaptainService.ts`. Older clients still send them, and removing them would make older clients fail to decode.
    - New clients stop reading the palette.
    - `color` is still required, so `duetAvatar` writes one fixed value for every Duet.
    - `captainPaletteFor`'s Chorus check reads `color === "orange"` to spot the old fleet default. Chorus uses the night-sky emblem whatever is stored, so that check can go.
  - **The one tint that used the palette.** `data-duet-palette` sets `--duet-ink` in `duetShell.css`. Today that only colours the left rule of a morning brief (`[data-duet-brief-body]`, rendered by `MorningBriefs.tsx`) and is set on the sidebar row (`CaptainsShelf.tsx`) and the timeline (`MessagesTimeline.tsx`).
    - Either give each emblem one accent colour taken from its art, or use the neutral hairline.
    - Then remove the 12 `[data-duet-palette]` rules, `DUET_PALETTE_ORDER`, `DUET_PALETTE_SWATCH`, `captainPaletteFor` and `duetAvatar`'s palette argument from `captainPalette.ts`.
    - `DuetTaskContextHeader.tsx` passes `palette` through too.
- **Labels.** `captainAvatarLabels.ts` on web and mobile gets the new names. Re-run `vp run i18n:generate` for the translations.
- **Mobile.** `apps/mobile/src/features/captains/DuetCreature.tsx`, `duetOrbMotion.ts` and `CaptainCreateSheet.tsx` need the same swap.

### Making a new emblem

Use the 12 files in [`emblems/`](emblems) as the reference set. A new one should sit in a row of them without standing out.

**Canvas**

- `viewBox="0 0 32 32"`, with `width="32" height="32"`.
- Keep the drawing inside about 1.5px of the edge, so it holds a 26px circle crop and doesn't clip.
- Check it at 14px. If the subject isn't readable there, simplify it before adding detail for 96px.

**Colour**

- 2 to 4 flat fills. No gradients, filters, blur, drop shadows or opacity tricks beyond one `opacity` on a secondary shape.
- Pick from the warm night colours the set already uses:
  - Warm lights: `#f3c66d`, `#f6d77a`, `#f4e4b4`, `#fbe2a8`.
  - Cream: `#f2ece1`, `#f4eee4`, `#efe4d2`.
  - Coral and red: `#e2644e`, `#d85a49`, `#f4a081`.
  - Pink: `#f08ba1`, `#e9758f`, `#f4c3d6`.
  - Violet: `#cdb8ff`, `#7660c6`, `#a690e8`.
  - Night blue: `#2a2e63`, `#2c2459`.
- Use one lit or warm colour as the focus, the thing that glows, and keep the rest quieter.
- The colours are fixed in the file and don't change with theme. Check the emblem on both the dark (`#141414`) and light (`#f7f7f7`) sidebar.

**Strokes and glow**

- Mostly filled shapes. Use a stroke for lines that are lines: waves, rays, rings, a book's spine.
- Stroke widths run from 1 to 2.6px. Use about 2px for a main line and 1 to 1.5px for detail, with `stroke-linecap="round"`.
- There's no outline around the whole shape.
- Glow is drawn, not filtered: a lighter inner shape on the lit side (as in [`lantern.svg`](emblems/lantern.svg)), or a few 0.7 to 0.9px white star dots.
- At most one four-point sparkle (the `M x y l .6 1.7 1.7 .6 -1.7 .6 -.6 1.7 -.6 -1.7 -1.7 -.6 1.7 -.6z` shape in [`night-sky.svg`](emblems/night-sky.svg), scaled to taste).

**Sky backdrop**

- Duet emblems have no backdrop: they sit straight on the sidebar.
- Only an emblem that is itself a sky (like Chorus's [`night-sky.svg`](emblems/night-sky.svg)) draws its own dark disc as the first shape: `circle r="15"` in a night blue, then the scene on top, then stars and the sparkle last.
- The separate sky disc ([`sky-disc.svg`](sky-disc.svg)) is only for Solo moons, so they read differently from Duets.

**Registering it so it shows up**

1. Add the file under the web app's emblem art. Today that's the creature definition in `packages/client-runtime/src/state/captainCreatures.ts`; after this redesign it's whichever folder or map holds the static emblem SVGs.
2. Add its key to `DuetEmblem` and `DUET_EMBLEM_ORDER` in `packages/client-runtime/src/state/captainPalette.ts`. The order is the picker's order.
3. Map it to a stored shape in `DUET_PICKER.emblems` (same file). Use a free picker shape if one is left. Once all 13 are used, add a new literal to `captainAvatarPickerShapeLiterals` in `@t3tools/contracts` (`captainIdentity.ts`). Older clients decode the preset as a closed set, so check what they do with a shape they don't know before you ship one.
4. Name it in `captainAvatarLabels.ts` on web and mobile, then run `vp run i18n:generate` and `vp run i18n:check`.
5. Add it to mobile's emblem drawing (`apps/mobile/src/features/captains/DuetCreature.tsx`), or mobile falls back to its default.
6. Look at it in the editor picker at 96px, in a sidebar row at 28px and in the chat header at 18px.

## 3. Solos: a moon on a night-sky disc

![Solo card in a Duet](images/solo-card.png)
![A Solo open beside its Duet](images/solo-split.png)
![Moon phases by provider](images/moons.png)

A Solo is a moon, and the moon's phase shows its state. The moon sits on a small night-sky disc ([`sky-disc.svg`](sky-disc.svg)), the same sky as Chorus, which gives Solos as much presence as the Duet emblems.

**Moon phases** ([`moons/<provider>/<state>.svg`](moons), viewBox 16)

| State | Drawing | Maps from `DuetSoloRow` status |
| --- | --- | --- |
| `queued` | New moon: a dark disc, a dashed rim in the provider tone and a faint thin crescent | `scheduled`, and anything not started yet |
| `working` | Gibbous moon, lit from the right, with two craters | `working` |
| `waiting` | Gold (`#e9be6b`) crescent with a small spark, the same for every provider | `needs-input` |
| `done` | Full moon in the provider tone, four craters and a soft rim highlight | `ready`, `done` |
| `failed` | Red eclipse: a `#5a2622` disc, a `#ef9087` crescent and ring | `failed` |
| (suggested) | The queued moon at 50% opacity | `stopped`, `offline` |

**Provider tones.** The colour says who is working.

| Provider | Tone |
| --- | --- |
| Claude | `#e5835f` |
| Codex | `#a9c6e6` |
| Cursor | `#cfc6b8` |
| Grok | `#b9a7f0` |
| OpenCode | `#9dc483` |
| Kiro | `#e9be6b` |
| Pi | `#6fc2b8` |

Two shades are derived from each tone:

- Crater shade: `color-mix(in srgb, tone 38%, #121320)`.
- Queued night: `color-mix(in srgb, tone 14%, #14151f)`.

The exported files have both mixed in already. Antigravity, Muse Code and fx aren't in the mockup and need a tone in the same lightness band.

**Sky disc**

- `radial-gradient(120% 120% at 50% 0%, #262a4a, #12131f 60%, #0b0b12)`.
- Four 1px stars at 33 to 60% white.
- A 1px inset ring at 6% white.
- It stays dark in the light theme too, like the Chorus emblem.

| Where | Disc | Moon |
| --- | --- | --- |
| Solo card in a chat | 40px | 24px |
| Solo pane header (hero) | 56px | 34px |
| Overview "In flight" and "Recently finished" rows | 28px | 17px |
| Solo tabs, sidebar mini-moons under a Duet | No disc | 12 to 14px |

**Solo card**

| Part | Value |
| --- | --- |
| Layout | Full message-column width; padding 10px 14px 10px 10px; 12px gap; 18px radius |
| Background | Panel background (`#1c1c1c`) with a 1px hairline ring (`box-shadow: 0 0 0 1px`) |
| Selected | 1.5px ring at foreground 45% |
| Text | Title 14px weight 600; meta line 12px dim, "Solo · Codex · GPT-6.2 Sol · 4m 10s" |
| Done pill | 12px weight 500, 2px 8px padding, full radius, success text on `color-mix(in srgb, success 12%, transparent)` with no border |
| Working label | Plain text in the working colour |

**Where it goes on `ksg/dev`**

- `apps/web/src/components/chat/DuetSoloRow.tsx`: the status dot and the `avatar` slot become the disc and moon. The status label stays.
- `apps/web/src/components/chat/V2LifecycleRow.tsx`: `EnvironmentSubagentAvatar` (around lines 378, 639 and 825) is what the moon replaces. It already knows the provider driver, which picks the tone.
- `apps/web/src/components/captains/SoloRequestStrip.tsx` and `apps/web/src/components/chat/SoloRowMeta.tsx` use the same moon at the small size.
- `apps/web/src/components/captains/CaptainsOverviewTasks.tsx` and the sidebar Duet rows in `CaptainsShelf.tsx` use the mini-moons.
- Mobile Solo rows need the same treatment.

## 4. One chat bubble for Duets and threads

![Duet bubbles](images/duet-bubbles.png)
![Thread bubbles](images/thread-bubbles.png)

Threads use exactly the Duet's bubbles, so the two views read as one app. The Duet bubble on `ksg/dev` already matches the mockup in the default theme. The change is mostly about where it applies.

| Part | User bubble | Assistant bubble |
| --- | --- | --- |
| Fill | `--duet-user-bubble` (default `--primary`: `#f0f0f0` dark, `#0f0f0f` light) | `--duet-assistant-bubble` (default `--message-surface`: `#252525` dark) |
| Text | `--on-accent`; attachment chips and meta in `--on-accent-muted` | Foreground |
| Radius | 24px, with an 8px tail at the bottom end (`rounded-3xl rounded-ee-lg`) | 24px, with an 8px tail at the bottom start (`rounded-3xl rounded-es-lg`) |
| Padding | 10px 15px | 10px 15px |
| Width | Max 72% of the column in the mockup; 85% today, either is fine | `w-fit`, max 88% |
| Type | 15px, line-height 1.55 | 15px, line-height 1.65; 8 to 12px between paragraphs |
| Above | None | Byline: an 18px emblem (Duet) or 16px moon (thread provider), name at 13px weight 600, then meta |
| Border or shadow | None | None |

In light themes the mockup used `#ececec` for the assistant bubble on a `#f7f7f7` page. Today's light `--message-surface` is `#fdfdfd`, which barely separates from the page. Worth a check while you're there. Per-theme overrides such as `themes/ksg-salon.css` stay as they are.

**Where it goes on `ksg/dev`**

- `apps/web/src/components/ChatView.tsx`, around line 4143: the bubble styles only apply inside `data-duet-conversation`, which is set only when `duetComposerDesktop` is true (a Captain, not embedded, not a mobile viewport). Thread chats need the same scope. Either set the attribute for threads too, or move the bubble rules to a shared attribute that both use.
  - Check what else hangs off `in-data-duet-conversation` (timeline padding in `MessagesTimeline.tsx`, `ComposerRequestCard.tsx`) and decide whether threads take those too.
- `apps/web/src/components/chat/TimelineUserMessageRow.tsx` (around line 1125) and `TimelineAssistantRows.tsx` (line 41): today's bubble classes. These only change if you adopt the 72% user width.
- `apps/web/src/index.css`, around lines 6925 to 6990: the `[data-duet-conversation] .duet-user-bubble` and `.duet-assistant-bubble` rules follow the scope change.
- The thread's assistant byline is new. Threads have no emblem, so the byline uses the provider's moon.
- Mobile web is excluded by `!isMobileViewport` today, and the React Native app has its own rows. Both need a decision.
