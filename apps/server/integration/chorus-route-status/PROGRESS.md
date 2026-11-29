# Issue 22 progress

- [x] Built and validated the measurement harness.
- [x] Captured baseline A/A metrics in `.t3/chorus-baseline` for 128 routes, four/eight peers, 20/200 ms RTT.
- [x] Implemented optional per-environment batch receipt reads with version cursors, fallback polling, offline backoff, and last-known-state preservation.
- [x] Focused captain tests: 16/16 passed.
- [x] `vp run typecheck`: apps/server and packages/contracts passed.
- [x] `vp run integration:chorus-delivery-faults`: all four fault drills passed.
- [!] Full candidate matrix exposed a harness deadline/backoff interaction: all 96 online routes settled in the 4x20 run, while the 32 offline routes remained inside backoff. Candidate smoke passed 8/8 with recovery.
