# Mobile startup and Chorus performance

Branch: `ksg/mobile-startup-chorus-perf`
Base: `origin/ksg/dev` at `8f9e004600f2e2ba1ad211cfc0ff8b365fbc1596`

- [x] Rank 1: publish cached Chorus state before peer probes and coalesce refreshes.
- [x] Rank 3: send bounded assistant excerpts with Captain snapshots and use them on mobile.
- [x] Rank 2: release steady shells and splash after the first usable host is ready.
- [x] Focused tests and `vp run check:changed`.
- [x] Push the branch and record the commit SHA.

Implementation notes will be added after each step.

Rank 1 uses a local learned-home snapshot for the first emission. A shared Deferred keeps
overlapping refresh calls on one peer probe, and the settled result publishes offline or conflict
only after the peer result is known. Focused FleetChorusService tests pass.

Rank 3 adds an optional bounded excerpt to Captain snapshots. The server reads only the latest
settled assistant message, and mobile rows use it without quiet thread subscriptions while old
servers retain the cached detail fallback. CaptainService and DuetHomeSection tests pass.

Rank 2 shortens the steady-shell reorder window, excludes hosts with no cached baseline from the
hold, and lets the splash hide after the first usable shell and Home rows are ready. Steady-shell
and launch-splash tests pass.

The wire-budget regression and all focused tests pass. `vp run check:changed` passes with the
repository's existing warnings. The branch is pushed at `445b3be6adce94969512871683906f09d284b27c`.
