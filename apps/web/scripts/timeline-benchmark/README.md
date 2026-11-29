# Long timeline profiling, issue #24

Baseline `e775e6556f`. The measurements support keeping the current timeline implementation. Two long, fully paged threads remained usable on repeated switches, and their post-GC footprint plateaued when V8's optimizing tiers were disabled. Historical row wrappers did render during Replay, but the probe saw no rerenders of their historical text bodies. The branch adds the benchmark and evidence.

## Production baseline

Four fresh renderer and server samples per surface, with the identical build assigned to A/B/B/A labels. Every sample switched 50 times after warming both threads, then sent the same Replay (dev) `showcase` prompt to Alpha and approved its request. Values are the median of the four run statistics. Brackets give the range of the four runs. The A/A floor is the largest absolute difference within the two adjacent same-build pairs.

| Measurement                                  |              Chromium | Chromium A/A floor |               Electron | Electron A/A floor |
| -------------------------------------------- | --------------------: | -----------------: | ---------------------: | -----------------: |
| Switch to usable frame, p50                  |  40.3 ms [38.5, 44.0] |             5.5 ms |   42.1 ms [41.8, 43.1] |             0.8 ms |
| Switch to usable frame, p95                  |  52.7 ms [51.7, 55.1] |             3.4 ms |   52.3 ms [50.6, 53.8] |             2.9 ms |
| Streaming frame interval, p95                | 16.75 ms [16.7, 16.8] |             0.1 ms |   18.4 ms [18.3, 18.4] |             0.1 ms |
| Streaming frame interval, max                |  33.4 ms [33.3, 33.4] |             0.1 ms | 100.1 ms [35.4, 201.4] |           117.9 ms |
| Estimated 60 Hz deadlines missed per turn    |            1.5 [1, 3] |                  2 |            7.5 [2, 30] |                 24 |
| Main-thread tasks of at least 50 ms per turn |              0 [0, 0] |                  0 |               0 [0, 0] |                  0 |
| Long animation frames per turn               |              0 [0, 0] |                  0 |             1.5 [0, 3] |                  2 |
| Post-GC heap growth over 50 switches         | +3.64 MB [3.60, 3.73] |            0.12 MB |  +3.64 MB [3.63, 3.69] |            0.06 MB |
| DOM nodes / JS listeners over 50 switches    |            −269 / −39 |              0 / 0 |             −269 / −39 |              0 / 0 |

The switch probe starts at the sidebar click timestamp and reads the first animation frame with the destination route, destination rows, and a visible composer without the timeline loading placeholder. A frame interval is the gap between consecutive `requestAnimationFrame` timestamps. Missed deadlines are estimates based on 60 Hz. The Electron tail moved substantially between identical runs. Its longest long animation frame was 206.6 ms with zero blocking duration, split across callback and rendering time. The individual task observer reported zero tasks of 50 ms or more. These observations leave the source of the Electron tail unresolved.

The observed range plus the A/A floor gives provisional investigation thresholds of 59 ms switch p95 and 17 ms frame p95 on Chromium, and 57 ms and 19 ms on Electron. Re-estimate the floors on another host or viewport. The Electron maximum frame interval and missed-deadline count are too noisy here to use as gates. No product candidate was selected for A/B.

## Memory, render counts, and interactions

Warm post-GC heap with normal V8 tiers rose from 60.32 MB to 64.00 MB on Chromium and from 60.77 MB to 64.43 MB on Electron over the first 50 switches. In separate 250-switch soaks with Sparkplug, Maglev and TurboFan disabled, the initial footprint shrank over the first 50 switches. Heap then held within 0.09 MB on Chromium and 0.11 MB on Electron. The late DOM and listener counts were identical at every checkpoint.

| Renderer, V8 tiers disabled  | Start |    50 |   100 |   150 |   200 |   250 |
| ---------------------------- | ----: | ----: | ----: | ----: | ----: | ----: |
| Chromium heap, MB            | 46.23 | 45.39 | 45.39 | 45.47 | 45.47 | 45.45 |
| Electron heap, MB            | 46.44 | 45.60 | 45.71 | 45.66 | 45.65 | 45.67 |
| DOM nodes, both renderers    | 2,548 | 2,279 | 2,279 | 2,279 | 2,279 | 2,279 |
| JS listeners, both renderers | 1,069 | 1,030 | 1,030 | 1,030 | 1,030 | 1,030 |

The regular-tier growth warrants checking warm-up in future comparisons. The isolated A/B-thread loop with the tiers disabled showed no progressive retained footprint. This test exercises two repeatedly visited threads and makes no claim about many distinct threads or a long-lived production session.

A separate Chromium allocation-sampling soak recorded 255 live samples with timeline derivation or rendering on their allocation stacks before switching and 230 after 250 switches. Sampled bytes fell from 2.16 MB to 2.00 MB. Markdown-related samples fell from 84 to 72 and from 0.70 MB to 0.61 MB. These are sampled allocations and the categories can overlap. A full heap census crossed the benchmark's 4 GiB RSS guard and was stopped, so exact retained row and body object counts are unavailable.

Separate instrumented Replay runs reported 149–151 React root commits in Chromium and 150–155 in Electron for 45 emitted text chunks, or 3.31–3.44 commits per emitted chunk across both surfaces. This ratio includes tool, plan, approval, startup and settlement events. The two Chromium repeats differed by 2 commits and the Electron repeats by 5. Ten historical message rows were mounted at the start of each probe. Their reused descendants registered 696–712 function-component renders across the full turn, including wrapper work and changes in list position. The probe counted zero renders with the fixture's historical text prop. It measures rendered fibers, so these observations do not establish that every historical row avoided updates or that every kind of expensive body was skipped.

Sourcemap attribution in the instrumented runs put 73–87 ms of self time in `MessagesTimeline.logic.ts` across a roughly 6-second run. Fold derivation appeared in both profiles. No repeated parsing of historical Markdown emerged in the samples. The full-turn cost includes structural events, where rebuilding fold membership is expected. The uninstrumented p95 and long-task results gave no evidence for changing that logic.

The timing samples checked 112 history prepends. The first fully visible row stayed at the same offset after every prepend. Both interaction passes found a hidden result from turn 4 and expanded a command with visible output in the same fixture. The app also opened a 40-file branch diff, with 32 file headers mounted at the check.

| Exploratory interaction sample                                   | Chromium | Electron |
| ---------------------------------------------------------------- | -------: | -------: |
| Query entry to visible offscreen result                          | 224.8 ms | 215.7 ms |
| Composer keydown to first frame with inserted text, p95, 12 keys |  14.7 ms | 106.1 ms |

The key probe times the first frame eligible to paint the composer update. One Electron key reached 106.1 ms while the other 11 took 15.4 ms or less. These interaction timings are single-sample observations, with the diff open, and supply no gate or cause for the tail.

The interaction and navigation series ran separately on copies of the same fixture. In two attempts to chain them in one page, a click on Alpha after the stream and diff close left the route on Beta. The repeated-switch baseline and soaks start from the warmed idle threads and completed on both renderers. The chained ordering remains unverified.

Mobile uses `KeyboardAwareLegendList` in [ThreadFeed](../../../mobile/src/features/threads/ThreadFeed.tsx). The existing [mobile metrics cases](../../../../scripts/metrics/mobile/cases.ts) already report JS and UI frame gaps for `scroll-long` and `switch-working` and can sample post-GC Hermes heap. FlashList blank-cell counters do not apply to this feed. No simulator ran.

## Reproduce

Measured on the shared Mac Studio, Apple M5 Max, 36 GiB, macOS 27.2.1 build 26B131, AC power, Low Power Mode off, display at 60 Hz, 1512 × 900 CSS-pixel viewport, and loopback HTTP/WebSocket. The browser was Chromium headless shell 156.0.8078.4. The Electron run used a hidden BrowserWindow on Electron 44.10.1 and Chromium 152.0.7977.169 with fresh user data. It loaded the same production bundle and excluded the desktop app's native IPC. The test-t3-app Browser panel pilot confirmed paging in the installed Electron renderer. Other Studio workloads ran during the samples. Timing runs used minified production assets and no React hook or CPU profiler. The benchmark halts if its process tree crosses the 4 GiB RSS limit.

From the repository root, with dependencies and Playwright's pinned headless shell installed:

```sh
(cd apps/web && vp build)
vp run --filter @t3tools/web benchmark:timeline:seed
for run in a1 b1 b2 a2; do
  vp run --filter @t3tools/web benchmark:timeline "chromium-$run" chromium timing
done
vp run --filter @t3tools/web benchmark:timeline electron-a1 electron timing
vp run --filter @t3tools/web benchmark:timeline chromium-r1 chromium render
vp run --filter @t3tools/web benchmark:timeline chromium-i1 chromium interaction
vp run --filter @t3tools/web benchmark:timeline chromium-s1 chromium soak
TIMELINE_BENCH_ALLOCATIONS=1 vp run --filter @t3tools/web benchmark:timeline chromium-s2 chromium soak
```

On this host the global `vp build` rejected the workspace's Vite core alias. The measured build succeeded via `(cd apps/web && node node_modules/vite/dist/vite/bin/vite.js build)`.

The seed uses the baseline transfer-budget event helpers and the repository scenario home setup. It seeds 140 turns and 2,240 projected items per thread. It does not cherry-pick #26. The cold window starts with 10 turns and seven prepends exhaust earlier history. Default turn folds and virtualized rendering remain active, with 14 timeline row elements mounted at the start of each timing run. The headless fixture uses only Replay and an isolated SQLite copy under `.t3/audit-24`. Run one sample at a time. Every sample gets a unique result directory. The server binds a free loopback port unless `TIMELINE_BENCH_PORT` sets one.

Each completed run writes `raw.json`. Render runs also write `stream.cpuprofile`. Allocation sampling starts before history load and emits live allocation profiles before and after the 250 switches, after garbage collection. Use the build's `.map` files to resolve original source paths. Preserve the raw artifacts with both sets of A/B timings if you test a change.
