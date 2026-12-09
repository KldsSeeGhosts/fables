# Custom frontends on desktop

Try an agent’s UI changes in your everyday Fables window, or preview another Fables branch, without installing a new build. Switching frontends reloads the window. Your servers, Duets and running agents keep working, and the desktop app keeps its connections and preferences. Save any unsent work first.

A custom frontend replaces only the window’s interface. The desktop app still supplies its own bridge and local server, so Duets, Chorus, Honcho memory and other server features come from the installed Fables, not from the frontend you load.

> **Only use code you trust.** A custom frontend runs with your desktop permissions. It can read conversations, access connected environments and run commands. That includes changes made later by agents and other contributors.

## Watch your agent’s edits live

If your agent is editing Fables on the same machine as your desktop app, paste this into its thread.

```text
I want to see your UI edits live in my running Fables desktop app.
Reuse the Vite server for the worktree you're editing, or start one
with `vp run dev:web` from that worktree's root. Don't start a backend.
Send me the exact Local URL as soon as Vite is ready, and keep Vite
running while you work.
```

**If you’re an agent following this guide**, send the URL with instructions to open **View → Use Custom Frontend…** in the desktop app, paste the URL, and choose **Trust and Use** if the user trusts the checkout. For [Tailscale or LAN](#connect-over-tailscale-or-a-lan), also send the fingerprint when it appears in the server terminal so the user can compare it before confirming.

## Choose a frontend

Open **View → Use Custom Frontend…** in the desktop app. Paste a development server URL or a build folder path, then choose **Trust and Use**. Fables remembers this choice on this device.

- **Live edits** — In a Fables checkout that matches your installed app, run `vp run dev:web` and paste the **Local** URL. React and CSS changes usually appear without a page reload. Changes outside a component can reload the whole window.
- **Built files** — Paste the full path to the folder containing `index.html`, such as `~/projects/fables/apps/web/dist`, or choose **Browse…**. Fables watches the folder and reloads when the build changes.

Use a checkout compatible with your desktop app and servers. The URL option requires the Vite plugin in `apps/web/vite.config.ts`. For other build tools, use a build folder.

## Preview a Fables branch

Use this to try a pull request or a Duet’s branch before it ships. Check **Settings → About** for your installed Fables version and its included upstream nightly. Branches from `ksg/dev` near that release work best. The installed app supplies the desktop bridge and local server, so a branch that adds server or bridge features shows them only after you install a Fables build that has them.

Follow the [development guide](../operations/00_development.md) to set up Vite+. From the branch’s worktree, either start Vite for live edits or build once:

```sh
vp i
vp run dev:web            # live edits: paste the Local URL
# or
cd apps/web && vp build   # built files: choose apps/web/dist
```

Add `--watch` to `vp build` to rebuild on edits. Keep these parts of the web app intact when customizing it.

- Put `index.html` at the root of the build folder and keep asset URLs relative to the origin, such as `/assets/app.js`. Desktop serves the files at its own `t3code://app` address.
- Keep desktop hash routing so reloading a thread returns you to that thread.
- Let the desktop bridge supply the backend address. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset. Check that the installed app supports any new bridge methods before calling them.

## Keep a branch up to date

When Fables updates, bring the branch forward so it matches the new desktop app. Merge `ksg/dev` into the branch. Don’t rebase it onto an upstream T3 Code tag: Fables moves forward by merges, and upstream nightlies reach Fables only through the [KSG fork procedure](../operations/ksg-fork.md#syncing-with-upstream).

**If you’re an agent following this guide**, work in the branch’s own worktree, merge `origin/ksg/dev`, keep the branch’s intent when resolving conflicts, then run `vp i` and the package typechecks the merge touched. Restart `vp run dev:web` or rebuild `apps/web`, and report the conflicts you resolved. Push only when asked.

## Use your existing T3 Connect sign-in

The desktop app keeps your sign-in when you switch frontends. If your frontend has no T3 Connect settings, it uses the public settings bundled with the desktop app. This works with both `vp run dev:web` and a build folder. You can leave `.env` alone.

If a branch configures its own deployment, supply the full set of Clerk and relay settings, and use a desktop build configured for that deployment too. The installed app only allows sign-in scripts from its own Clerk deployment. Fables keeps the two deployments separate. Older frontends need a rebuild from a version that supports desktop defaults.

## Connect over Tailscale or a LAN

On the other machine, run `vp run dev:web --share` for Tailscale and use the HTTPS address of the shared web server. For a trusted LAN, run `vp dev --host <LAN-IP>` from `apps/web` and use the **Network** address. Only expose a development server to people you trust. Prefer HTTPS or Tailscale. Plain HTTP leaves source code and hot reload traffic visible to the network.

Paste the server’s root URL, without a path, pairing code or query string. Compare the fingerprint shown by Fables with the one printed in the development server’s terminal. Cancel if they differ. A new identity at a saved address needs your approval again.

## Switch back or recover

**View → Restore Bundled Frontend** clears your saved choice. The desktop app owns this menu, so you can use it even if the custom page is blank or stuck.

If the current build disappears, the window reloads when `index.html` returns. You can also choose **Try again** after fixing a failed load. Both the load error page and the app’s crash screen offer **Use bundled frontend** to switch back.

If the development server stops, the window keeps the last page it loaded. Fables reloads it when the same checkout's server is back. Restarting Vite therefore doesn't drop you back to the bundled frontend. If the saved source is missing or its identity changes at startup, the app also opens with the bundled frontend. The **View** menu still shows the saved source. Once it’s available, reopen **Use Custom Frontend…** and confirm the prefilled value, or restart Fables.
