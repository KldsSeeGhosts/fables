# Mobile startup and Chorus performance

Branch: `ksg/mobile-startup-chorus-perf`
Base: `origin/ksg/dev` at `8f9e004600f2e2ba1ad211cfc0ff8b365fbc1596`

- [x] Rank 1: publish cached Chorus state before peer probes and coalesce refreshes.
- [ ] Rank 3: send bounded assistant excerpts with Captain snapshots and use them on mobile.
- [ ] Rank 2: release steady shells and splash after the first usable host is ready.
- [ ] [ ] Focused tests and `vp run check:changed`.
- [ ] Push the branch and record the commit SHA.

Implementation notes will be added after each step.

Rank 1 uses a local learned-home snapshot for the first emission. A shared Deferred keeps
overlapping refresh calls on one peer probe, and the settled result publishes offline or conflict
only after the peer result is known. Focused FleetChorusService tests pass.
