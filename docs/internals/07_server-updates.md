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
2. The launcher publishes the SQLite snapshot with its paths and members, then records the trial
   phase durably before spawning the new runtime. The trial must finish migrations, acquire fallible
   dependencies, bind HTTP, and hold long-running roots at the activation gate before reporting
   `prepared`. Files outside SQLite, such as attachments, are outside this rollback boundary.
3. The launcher commits the new selection durably before replying `committed`. An uncommitted trial
   requires a proven restore before any child starts. The launcher validates live targets and
   snapshot members before removing the failed trial's journal or copying files. Recovery repeats
   the restore after an interruption and retains the pending state and available files if it
   cannot complete. The previous runtime starts after the restored files and terminal state are
   durable.

Install a launcher with these safeguards locally before relying on them for remote updates. A
remote update runs under the launcher already installed on the host, including on the first update
to a runtime containing this change. Upgrade the launcher with no update pending. The server IPC
protocol is unchanged, and older children can still complete the usual prepare and commit
exchange. A child with the new updater can retry after discovering its own terminal outcome in the
durable state, including under an older launcher. Older children need a restart to clear an
accepted update that a newer launcher cancelled.

An older pending record without a phase is treated as a possibly started trial. Recovery can use a
format 1 snapshot when its recorded paths and members match and its sidecars are regular entries.
A pending update with a missing or metadata-free snapshot, or an older ambiguous terminal record,
requires manual recovery. Current path spelling cannot establish which files the old launcher
captured. Keep the launcher at this version or newer while an update or recovery is pending.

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
