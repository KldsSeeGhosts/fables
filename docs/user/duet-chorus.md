# Chorus

Chorus is the fleet-wide coordinator for your linked machines. Ask it what's happening across your Duets or ask it to route work to the Duet that owns a project. It can start a Solo for a one-off in a project no Duet covers. If that project comes up again, Chorus suggests giving it to a Duet. Keep ongoing project state in the Duet that owns the work.

## Duet navigation

The sidebar and the mobile Home screen open on four places: Chorus, **Needs you**, your Duets, and **History and scratch**. Needs you counts each question or approval waiting on you and each Duet result waiting for your review. It also shows how many of your machines are online. That count is separate from what the Duets are doing, so an offline machine never looks like an idle Duet. On mobile, Home lists the newest few items that need you and a short Duet list. **All Duets** opens the rest.

Opening a Duet always goes to its current conversation. A link to an earlier conversation still opens that conversation. Ordinary threads, pins, and drafts stay under History and scratch, and **New scratch thread** starts a thread outside any Duet.

To go back to the full Duets and Threads layout, turn off **Duet navigation** in **Settings → General**. Turning it on or off doesn't change any thread, pin, draft, or link.

## A Duet's profile and composer

In a Duet or Chorus conversation on web and desktop, the right panel button opens the Profile. Drag its divider to resize it. Its Activity tab lists the Solos at work, with the last day's finished ones folded below them, and the Duet's scheduled routines and recap. **History** next to Solos lists every Solo the Duet has started, archived ones included. To give the Duet more work, send it a message; while it is busy, the message waits in its queue.

Below the message input, the composer shows the conversation's machine and workspace and lets you choose its model, reasoning effort, and permissions where supported. Once a conversation starts, its machine is fixed. Use the mic to dictate and Stop to interrupt active work.

In the Duet shell, **New tab** in the conversation header opens the standard launcher beside your conversation. Its tools belong to the conversation you opened it from. Choosing Terminal opens it below the composer. Press ⌘J on macOS or Ctrl+J on Windows and Linux to hide the terminal and bring back its running sessions.

On a phone, the profile stays in the Brief sheet, and **+ → Model and access** opens the conversation settings. Solos and ordinary threads keep the full composer.

With **Delegate the work** off, the Duet can edit directly in its current workspace. With it on, a Duet that owns one local Git project handles small changes in a dedicated worktree and delegates larger work to Solos. The first eligible edit can create the worktree and continue there. If the server cannot verify the worktree, the Duet explains why and delegates authorized edits to a Solo.

## Choose the Chorus home

One machine owns Chorus. In **Settings → Labs**, select the machine you want to host it and turn on **Chorus home**. Pick an always-on machine that you keep up to date. Fables creates Chorus there automatically and uses the same conversation after restarts. The row shows that setup is in progress while it waits for a model.

The pinned Chorus row appears above your Duets in web, desktop, and mobile apps. The app can connect to the home or to an updated machine that has a link to the home. Opening from another machine uses the linked thread relay to read the conversation. Connect to the home to send Chorus a message.

If a known home machine is offline or needs a server update, the pinned row says so. If the connected machine doesn't know a home, the row asks you to choose one in Settings. If two machines claim the role, Settings shows a warning. Turn **Chorus home** off on all but one machine. Use **Refresh** next to the home setting to recheck linked machines after a home change, outage, or update.

Turning **Chorus home** off archives that machine's Chorus and keeps its history. The pinned row follows the remaining home or asks you to choose one. The home adopts its existing active Chorus, or restores its most recently archived Chorus if it has one. Other machines archive their old local Choruses.

## Linked machines and trust

Link only your own machines. Linking a machine grants it full operator trust. The link's access level determines what it can do. Routing work to an existing Duet on another machine requires a full-access link.

A linked machine can miss a fleet read while it is offline or running an older version. In that case, Chorus answers and recaps can be incomplete. The Chorus recap lists machines that did not respond. When you enable scheduled recaps, the suggested time for Chorus is 15 minutes after the suggested time for other Duets.

A confirmed route can show an unknown status while its machine is offline. Routed work finishing does not wake Chorus. It gets route updates on your next user turn. Its own Solos can wake it when they finish.

## Run a Duet's Solo on a linked machine

Ask the Duet that owns the project to delegate a Solo to the linked machine. Register a checkout of the same Git repository on that machine. Fables matches its repository identity automatically if no other Duet owns or covers the linked checkout. If several checkouts match, name the project on the linked machine. The original Duet keeps ownership.

Ask for worktree isolation to give the Solo a separate checkout at the Duet's source commit. You can also require an exact commit. If the linked machine doesn't have that commit, fetch it there before retrying. The link's access level still limits the Solo. Its task belongs to the Duet conversation that started it, including after the Duet starts a new conversation.

A Duet can place a new worktree Solo on a linked machine that has a matching checkout, the exact source commit and the requested provider and model. It compares host load and work already assigned. Naming a machine overrides automatic selection. Shared checkouts stay local.

Enable [Load balancing](./remote-access.md) on web or desktop to send your machine preferences with each turn. Without preferences, the Duet gives each eligible machine normal weight. If only the local checkout has an unpublished commit, the Solo stays local. The Duet does not push commits to make a machine eligible.

Fables only places a Solo automatically on a linked machine if it can verify the same repository, base commit, provider instance, model, options and execution modes there. Work that names additional repositories or needs a custom worktree layout stays local unless you explicitly choose a host. Use structured requirements when the work needs a particular machine or SDK. If a launch is unconfirmed, retry with the original request ID and arguments so Fables checks the same host.

Update both servers to enable this. If a checkout still uses an old URL after a GitHub repository rename, update its `origin` to the current repository URL. For a checkout of Fables itself, the current URL is `https://github.com/KldsSeeGhosts/fables.git`. GitHub redirects can keep fetch working while the saved URL identifies a different repository to Fables.
