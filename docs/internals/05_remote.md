# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. Direct access, Tailscale,
SSH, and T3 Connect change how the client reaches the server; they do not introduce a different
execution model.

## Identity is independent of the route

- An environment keeps its ID across restarts and endpoint changes. Repository identity can
  correlate clones across environments (preferring `upstream` for PR features, grouping forks by
  `origin`), but work never silently crosses environments.
- [Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts) publishes
  atomically and retains repair state so concurrent initializers choose the same winner; do not
  sweep that recovery state as temp cleanup.
- **Routes are untrusted hints.** Only the connecting client can prove reachability. Never fall back
  to loopback when a shareable endpoint is unavailable (loopback names the client's own machine).
  Verify a direct or learned route answers as the expected environment before sending credentials,
  and never let a token paired over HTTPS downgrade to plain HTTP.
- Pull request routing trust covers the saved route set: adding or changing a route revokes trust;
  reordering does not.

## Peer links

A [peer link](../../apps/server/src/peer/PeerLinks.ts) lets one environment's agents work in another
by signing in to the target's `/mcp` as an ordinary OAuth client (`t3code-peer-link`). The receiving
side lists and revokes it in Sharing & access like any other session, and owns its expiry/renewal.

- **Mode ceilings always narrow.** Forwarded calls carry the calling agent's modes in
  `T3-Mode-Limit`, which the receiving `/mcp` can only intersect downward with the link's approved
  access.
- **Non-full-access links are fenced by `linkOrigin`.** Threads launched by a peer link (and their
  derived forks, subagents, and spawned threads) carry an immutable `linkOrigin` stamp enforced in
  shared access rules ([`mcp/linkOrigin.ts`](../../apps/server/src/mcp/linkOrigin.ts)). Below full
  access, linked work can mutate only threads with the same origin, cannot touch projects, settings,
  scheduled tasks, or further links, and skips project setup scripts and worktree layout commands
  (in a project that declares a layout, a worktree launch or handoff for such a thread fails;
  restoring a missing folder brings back plain checkouts). Full-access links are not fenced because
  their agents already run as the receiving OS user. Being unfenced only answers who asked: a
  layout command still runs only with a person's approval of its text, and for an agent only from
  a thread in Full access, both checked in
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) at every run.
- **Chorus identity comes from the sending host.** An authenticated linked operator attests
  which of its threads is its active primary Chorus. The receiver checks the header format and
  trusts the sending server to verify the current profile. Fleet reads, routing to a Duet and
  launching an uncovered-project Solo use that attestation. The receiver keeps its link and mode
  checks and checks coverage itself. The Solo launch has its own peer tool so a server that
  predates coverage checks rejects it.
- **Namespace idempotency keys.** All callers on the linking side share one session on the receiving
  side, so idempotency keys must be hashed with the caller's namespace before forwarding.
- **Remote Chorus delivery survives conversation and link changes.** The sender saves a random ID
  under its Chorus profile. An identical unkeyed send reuses an open route and starts a new route
  after the original finishes. An explicit `clientRequestId` gets the original receipt and rejects
  changed arguments. The sender retains settled receipts and their keys for 30 days. The receiver
  commits its receipt with the command and execution intent and retains it with its database receipts.
- **Receipt checks outlive the fast polling windows.** Background checks only read receipts and
  slow down after the initial confirmation and tracking windows. `duet_route_status` can check a
  durable receipt by ID after rollover or relinking. After the confirmation window, an identical
  unkeyed send returns the existing unconfirmed route without resending it. A keyed retry reuses the
  same ID and checks the active conversation, link and modes. A refusal proves no dispatch only
  when the receiver has no acceptance receipt and the sender has no earlier uncertain attempt.
- **Upgrade receivers before senders.** Old senders keep their existing `duet_send` and
  session-scoped `chorus_route_status` on upgraded receivers. Legacy command IDs are scoped to the
  link session, so a legacy retry after relinking can dispatch again. A new sender requires the
  durable peer tool. An older receiver explicitly blocks the send and prompts for an upgrade.
- **A scoped Duet's linked Solo stays in the initiating conversation.** The sending server checks
  that the active primary Duet owns the source project. Both servers resolve repository identities
  from registered Git roots and match by the fork's origin when it differs from upstream.
  A matching linked checkout can run the Solo without a stored Fleet replica if it has no local
  Duet coverage. An explicit replica must point to the source project. The receiver checks this
  before accepting a new launch, including requests from older senders. A linked replica worktree
  starts at the source checkout's HEAD or an explicitly requested commit. The receiver requires
  that commit to exist locally. Only a linked Duet attestation can use the scoped Solo launch tool.
  The sender saves the launch intent and stores the accepted thread as a remote delegated task.
  The receiver commits an argument-bound receipt with the thread and initial run. After an uncertain reply,
  the source can read this receipt through a replacement link, including a read-only grant.
  Recovery records the task under the original conversation and run, even after rollover.
  Keep the same `clientRequestId` and launch arguments when checking an uncertain launch.
  Upgrade the receiver before using this durable launch path. Older senders can still use the
  original launch request on upgraded receivers. Launches accepted before receipt verification
  cannot be replayed with verified arguments.
- **Linked Scratch acceptance records the exact initiating Duet or Chorus conversation.**
  The source saves the launch intent before forwarding. The destination verifies the linked
  Captain attestation and commits its receipt with the thread and initial run. The source
  can recover that receipt through the same linked read policy, including after a conversation
  reset or relink. Automatic recovery of unconfirmed launches slows down after the first 15
  minutes unless a client is watching the original conversation. A retry with the original
  `clientRequestId` keeps the original owner across turns and conversation resets. Identical calls
  without a key share a receipt during the
  initiating turn. Distinct launches of identical work can use different keys.
  The destination keeps control of the Scratch workspace and execution. The source keeps
  the last confirmed metadata and refreshes it while a client has that conversation open.
- **Upgrade linked destinations before launching Scratch with Lineage.** The sender requires
  the receipt-capable tool. Existing peers can still make legacy launches on an upgraded
  destination. The legacy launch receipt identifies the destination thread and link session,
  which alone do not establish the exact originating conversation. Backfill requires
  persisted authenticated evidence tying that conversation to the accepted destination launch.
- **Clients read linked threads as standard thread streams.**
  [`PeerThreadRelay`](../../apps/server/src/peer/PeerThreadRelay.ts) proxies the same stream format
  read-only so there is no second transcript schema to maintain.
- **Captain peer mail reaches the recipient's current primary conversation.** The
  [mail service](../../apps/server/src/captains/CaptainPeerMessages.ts) stores inbound mail by
  captain ID so it survives a conversation rollover. An agent's work handoff is delivered without
  a per-message confirmation, so the sender's caller, route and link checks are its only gate;
  agent notes still wait for the person's confirmation. Remote delivery requires a full-access
  peer link with an environment ID bound at pairing. Re-link older grants before sending peer
  mail. On an upgraded receiver, handoffs queue a turn in the recipient's conversation and unread
  notes appear in its next briefing. Delivery of the same message ID can be retried without
  starting a second turn.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects directly to each
environment without proxying traffic. A [hosted pairing URL](../../apps/web/src/hostedPairing.ts)
puts the backend target in the query and the pairing secret in the URL fragment so the secret never
reaches the hosted origin, then strips it from history.

## Desktop previews tunnel loopback

A desktop webview for a remote environment keeps `localhost` URLs and tunnels loopback connections
through `/api/preview/tunnel` on the environment's own origin:

- **Fixed SOCKS5 proxy, not PAC.** Chromium ignores PAC scripts for loopback hosts. Use a fixed
  proxy that routes only loopback through the tunnel (excluding link-local addresses) and never
  falls back directly—a failed or disabled tunnel must error rather than silently load the
  reviewer's own localhost.
- **Media tickets and local-owner check.** Desktop main holds no environment credentials, so the
  renderer supplies a media ticket per connection (also tracking route switches). Because Chromium
  cannot authenticate to SOCKS5 and a forwarded port is a plain local port, on Linux and macOS both
  listeners serve only connections the system attributes to the current OS user (`/proc/net/tcp`
  on Linux, `lsof` on macOS), and a connection whose owner cannot be read is refused. On Windows
  the listeners do not check the owner.

## Access and process ownership are separate

- Tailscale supplies an endpoint for normal pairing; auth remains the environment's responsibility.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the launcher started
  it; a server discovered already running must survive client disconnect.
- Remote servers outlive client releases. Clients negotiate features via advertised capabilities
  rather than assuming version parity. Process replacement uses the
  [update protocol](./07_server-updates.md).
