# Terminal overload benchmark

From the repository root on Linux, with workspace dependencies installed and Node 24 or newer on `PATH`:

```sh
MALLOC_ARENA_MAX=2 prlimit --as=4000000000 --core=0 -- node --disable-wasm-trap-handler --max-old-space-size=512 --max-semi-space-size=8 apps/server/scripts/terminal-overload/run.ts --rate 10 --seconds 120 --stall-ms 2000
```

Run with `--rate 1` for the other rate and `--stall-ms 0` for a WebSocket-only control. The address-space limit applies to the benchmark and its subprocesses. The benchmark uses temporary terminal logs and a random loopback port, not the installed app, database, or user credentials.

To compare against `e775e6556f` without a second checkout, set `T3_TERMINAL_BASELINE_REF=e775e6556f`. The runner reads the three changed production modules directly from that commit; the fixture, native dependency and other code stay the same. Check the diff before reusing this comparison method for a different ref.

The deterministic `fixture-25` child writes ANSI-colored lines and exits with code 23. A separate process runs the real JSON WebSocket clients. One withholds ACKs until 40% of the window, disconnects at 50%, and reattaches at 75%. Another ACKs throughout. A separate PTY echoes probes sent through `TerminalManager.write`, and the WebSocket client records their receipt timestamps. `--stall-ms` holds the producer's in-process publisher once, 20% into the workload, to separate an upstream stall from the ACK-stall case.

Each invocation writes a JSON summary to stdout and one JSON sample per second to stderr so a capped or timed-out run keeps its partial trace. `processPending` counts PTY bytes received minus output bytes delivered through the Manager, including the event the gated listener holds. `drainMs` measures the time from publisher release to the first empty Manager queue. It does not measure bytes still waiting in the PTY. Subscriber `queued` and `inFlight` count payload bytes at the stream and ACK boundaries, independently of history retention. The byte figures omit JSON escaping, event overhead and socket/kernel buffers. RSS, CPU and event-loop delay cover the terminal/RPC server process only, with no compression, and exclude the separate load client and PTY children. Record relative noise with repeated A/A runs of the same ref, then alternate A/B and B/A with the same flags. Run one fixture at a time on the same host.
