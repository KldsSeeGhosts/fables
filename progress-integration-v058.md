# v0.5.8 integration progress

- Started from `origin/ksg/dev` at `8f9e004600` after fetching `origin`.
- Reviewed release and mobile OTA procedures in `docs/operations/ksg-fork.md`.
- Merged `7621f9e380827471f0c75f677d57b3a40f1957db` and `a927db63b21478d6c626dada5d0cc0645f3d5a6b` cleanly.
- Removed the stray `progress-mobile-startup-chorus.md` from the startup branch.
- `vp run check:changed origin/ksg/dev` passed: 43/43 tasks, 12 test files, 346 tests, and 17 React Compiler tests.
- Pending: push, publish the release, verify feeds and checksums, and publish the iOS preview OTA.
