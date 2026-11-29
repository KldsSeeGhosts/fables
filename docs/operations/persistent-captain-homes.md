# Persistent Duet and Chorus homes

Run each Duet on the host that owns its work. Pick one always-on Chorus home. Pair clients to the
independently supervised server. Use a desktop-owned SSH launch for scratch work only: its server
can stop when the owning connection closes. See [background service setup](../user/background-service.md),
[Chorus setup](../user/duet-chorus.md), and [server updates](../internals/07_server-updates.md).

| Host           | Supervisor and availability                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS          | Use `t3 service install` as the intended user. The launchd agent starts at login and stops at logout.                                                                                                                                                                                                                                                                                                              |
| Linux          | Use `t3 service install` for the systemd user unit. Enable linger as described in the service guide if the home must start at boot and survive logout.                                                                                                                                                                                                                                                             |
| Native Windows | Run `t3 service install` in Windows as the intended user. Task Scheduler keeps the service running while that user is signed in. Lock the session when leaving it unattended.                                                                                                                                                                                                                                      |
| WSL            | Turn on systemd in the distro (`[boot] systemd=true` in `/etc/wsl.conf`); without it, `t3 service status` reports `user-manager-unavailable`. Install the Linux CLI, providers, and systemd user unit inside the distro. Use a separate Linux profile and workspace. A systemd unit does not keep the WSL instance or the Windows host awake. Use an always-on native host if WSL cannot meet the required uptime. |

Install and authenticate the provider CLI or SDK for the service user in the actual execution
environment. Verify `t3 service status` and run a bounded task from a second client before making
the host an owner. A sleeping client does not stop a task on a separate live host. A sleeping or
rebooting host cannot run work. After reconnecting, check the original run and pending route IDs
before retrying. A resumed run is not evidence that execution continued during the outage.

## Back up and rehearse

1. Pause new work and scheduled sends. For a rehearsal while the source stays live, wait until
   local work is idle. Pending routes on other hosts can stay pending. Use SQLite's online backup
   API, for example `sqlite3 "$SOURCE/userdata/statev2.sqlite" '.backup snapshot.sqlite'` from a
   private backup directory. Never copy a live SQLite database or its WAL with file-copy tools.
   The update launcher's rollback snapshots are not a backup service.
2. Use the same server version for the first restore. Put the completed snapshot at
   `userdata/statev2.sqlite` under a new `T3CODE_HOME`. Do not restore `environment-id` or its
   repair files, `settings.json`, `secrets`, `service.env`, or runtime state. Keep backup files
   private. Restore required attachments and workspaces separately while quiescent. Never sync
   a live state directory or `.git` workspace between hosts.
3. If the snapshot may contain active local work, fence the original host before booting the copy.
   A SQLite restore is not a read-only server. Boot the restored profile on a separate loopback
   port with `t3 serve --host 127.0.0.1 --port PORT --base-dir RESTORE_HOME`. Pair again and compare
   the `environmentId` in `/.well-known/t3/environment` on each server. Leave **Chorus home** off.
4. Turn on **Linked environments** and replace saved links with newly paired read-only links to
   the original destinations. The standby checks durable route IDs against destination receipts
   under the original sender identity. Inspect `chorus_delivery_intents` read-only for
   `request_id`, `message_id`, and `last_confirmed_at`. A missing receipt or offline destination is
   not permission to resend. Check legacy routes on the destination itself because their receipts
   are scoped to the original link session.

## Recover Chorus explicitly

While Chorus is down, open Duets directly on their hosts. Disable Chorus on the old home and stop
it before enabling Chorus on the replacement. If the old home cannot be reached, verify its
service cannot restart before promoting the replacement. An offline label or a revoked link alone
does not prove that. Home discovery reports conflicts; it is not a distributed leadership lock.

Enable **Chorus home** on the restored environment only after receipt review and fencing. Confirm
that the existing conversation returns and linked clients see one home. Use `duet_route_status`
with the original request ID to inspect a recovered route; the new environment cannot replay that
ID. Regrant full-access links only where future work needs them. Keep the old home's Chorus
disabled if that machine returns.

## Verification

| Platform       | Evidence                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux          | The isolated real-server [restore drill](../../apps/server/integration/persistentHomeRestore.integration.ts) used a live SQLite backup and three loopback profiles. It checked distinct environment IDs, a destination receipt reconciled by an archived standby, one destination dispatch, and explicit activation after disabling and stopping the original. No service was installed or restarted. |
| macOS          | Pending. Verify launchd login and logout, sleep and wake, and the restore drill.                                                                                                                                                                                                                                                                                                                      |
| Native Windows | Pending. Verify Task Scheduler sign-in and restart, sleep and wake, and the restore drill.                                                                                                                                                                                                                                                                                                            |
| WSL            | Pending. Verify distro shutdown, systemd user-unit restart, and the restore drill.                                                                                                                                                                                                                                                                                                                    |

Run the drill from the repository root with the repository-pinned Vite+ Node 26 on `PATH`:

```sh
vp run --no-cache --filter t3 test:restore-home
```
