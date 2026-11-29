# Fleet baseline

From the repository root, with the workspace dependencies installed on Linux:

```sh
vp run --filter t3 build:bundle && node apps/server/integration/fleet-baseline/run.ts --out "$(mktemp -d)/aa"
```

The default runs six fresh samples in alternating A/A order, with 60 seconds of
idle per sample. `a.json` and `b.json` keep the per-call measurements; `summary.json`
contains the median of the per-run summaries and the shared metrics A/A estimate.
For a production change, add `--candidate /path/to/other/dist/bin.mjs` to alternate
the two bundles, with the same idle and sample counts. Pass `--floors /path/to/aa/floors.json`
to apply the matching A/A estimate to `compare.md`. Record which commit each bundle
contains, and compare on the same machine.

To collect SQL detail after building the bundle:

```sh
node apps/server/integration/fleet-baseline/run.ts --profile --out "$(mktemp -d)/sql"
```

This runs one trace
sample with full server tracing and native SQLite probes on the writer, readers,
and checkpoint worker. Measure latency without `--profile`. The SQL summaries
rank native calls by elapsed time, report returned or affected rows, explain the
top reads with unbound parameters, and attribute SQL client and transaction spans
to receipt dispatches. SQL client spans include worker and queue time; native
calls do not. Transaction and statement sums overlap. SQLite's `changes` reports
its previous change count for some non-DML commands, such as `COMMIT`.

The fixture reuses transfer-budget events. The main server has 341 threads,
including 160 archived threads, 40 idle subagent threads, and eight Duets.
The peer has 334 threads and a Chorus with 24 completed historical remote route
records. The benchmark pairs the servers over loopback with a disposable
read-only peer link. The peer status RPC probes that link; this does not simulate
polling 24 pending Chorus deliveries.

The benchmark records:

- Receipt acceptance for 128 metadata commands per concurrency, and one cohort
  of replayed message dispatches at each of 1, 4, and 16 tasks. It verifies the
  accepted receipts in the database after shutdown.
- Inbound WebSocket transport bytes and data-message counts during turns, during
  idle, per peer status read, and across a 20-client cold reconnect burst. Turn
  traffic includes the shell and subscribed threads through the provider's
  terminal run event. Checkpoint and settlement updates may continue afterwards.
- Shell and legacy thread snapshot size, client JSON parse time separate from
  schema decoding, event-loop overshoot, and main WAL file size at phase
  boundaries. The profile also records a bounded thread snapshot and averages
  client CPU over 64 UTF-8 decode and JSON parse iterations for each snapshot.
  The loop monitor includes startup and all workload phases.

The two servers bind loopback only. They use scoped temporary directories beneath
`apps/server/node_modules` by default, delete their SQLite state on exit, and never
seed from the live install. Use `--state-parent` to place the temporary directories
on a different filesystem. Keep SQLite on disk rather than on tmpfs when measuring
durability costs. The Linux RSS guard stops only a benchmark server or its
descendants if it observes more than 4 GB.
