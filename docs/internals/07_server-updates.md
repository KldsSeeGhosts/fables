# Server updates

## Launcher ownership and compatibility

A [stable launcher](../../apps/server/src/serviceLauncher.ts) owns the runtime selected by systemd,
launchd, or Task Scheduler and is the only runtime writer of durable service state. Server children
request updates over inherited IPC and never rewrite their service definition. Foreground CLI
processes do not self-update.

Remote updates replace only the server child, not the launcher, so every existing background service
lags behind after a launcher-protocol bump. Keep new server runtimes compatible with the previous
launcher protocol unless impossible, and validate protocol compatibility during preflight.

Installations use exact versions and stage/preflight before publishing an immutable runtime so
restarts never depend on npm cache eviction or a moving tag.

## Commit boundary and database rollback

1. The launcher records the backup phase durably before stopping the old child. This phase permits a
   fresh snapshot from the previous database. A refused handoff can leave that child running and
   report the failed update ID over IPC.
2. After the old child exits, the launcher acquires the server's SQLite ownership lock before
   finishing the online snapshot or taking an offline snapshot. A durable reservation beside the
   lock protects the selection after the launcher releases it. The trial acquires the same lock
   through normal startup, using its inherited IPC context to match the reserved trial. It must
   finish migrations, acquire fallible dependencies, bind HTTP, and hold long-running roots at the
   activation gate before reporting `prepared`. Files outside SQLite, such as attachments, are
   outside this rollback boundary.
3. The launcher commits the new selection durably before replying `committed`. An uncommitted trial
   requires a proven restore before any child starts. Under the ownership lock, the launcher checks
   the reservation, live targets and snapshot members before removing the failed trial's journal or
   copying files. Recovery repeats the restore after an interruption and retains the pending state
   and available files if it cannot complete. The previous runtime starts after the restored files
   and terminal state are durable.

Install a launcher with these safeguards locally before relying on them for remote updates. A
remote update runs under the launcher already installed on the host, including on the first update
to a runtime containing this change. With no update pending, run `t3 update` on the host and accept
the restart, or run `t3 service install` from the desired CLI. Run `t3 service restart` if the update
deferred the restart. A local install or repair checks a cancelled update's recorded database
layout before replacing the selection. Resolve any layout error on the host before retrying.

The server IPC protocol is unchanged. An older child that uses the SQLite owner lock can still
run under the upgraded launcher and complete the usual prepare and commit exchange. Independent
servers and maintenance commands for that home must honor the reservation. Keep older independent
starts and other database writers stopped throughout an update or recovery. A child with the new
updater can retry after discovering its own terminal outcome in the durable state, including under
an older launcher. Older children need a restart to clear an accepted update that a newer launcher
cancelled.

An older pending record without a phase is treated as a possibly started trial. A trial without a
matching reservation, a pending trial with a missing or metadata-free snapshot, or an older
ambiguous terminal record requires manual recovery. Snapshot provenance covers the captured files.
The reservation establishes ownership after the copy. Keep the launcher at this version or newer
while an update or recovery is pending.

## Client acknowledgement

An accepted update RPC is only pending. Clients correlate the launcher's update ID with the
reconnected ready state to distinguish commit from rollback. Desktop updates use a two-phase handoff
(prepare token while connected, commit after receiving it) because installing stops the bundled
backend.

## Recovering interrupted threads

- On startup, retire effects tied to the lost process before admitting new work.
- Persist restart-continuation intent in the durable outbox and wait for activation before running
  it so slow providers never delay readiness or the launcher's commit boundary.
- Cap consecutive crash recoveries per unfinished turn so a crashing turn cannot loop forever.
- Never auto-continue a turn that is archived, settled, snoozed, user-stopped, or waiting on a
  blocking user action (approval, question, or secret).
