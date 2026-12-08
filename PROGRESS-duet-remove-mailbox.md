# Progress: remove Duet mailbox UI

Task: remove the Duet notes/inbox mailbox on mobile + web; sent handoffs already show in the sender Duet's Tasks and incoming handoffs in the recipient thread's Queued list. Keep pending peer approvals visible. No server/contract changes.

Base: `28a1a0a9f3` (ksg/duet-panel-tasks-fix), branch `ksg/duet-remove-mailbox`.

## Steps

- [x] 1. Branch setup + `vp i`
- [x] 2. Map all mailbox usage sites (mobile + web)
- [x] 3. Mobile removal: DuetProfileHandoffs, CaptainPeerInbox route + sheet, ThreadHeader unread dot/tint, dead mailbox helpers
- [x] 4. Web removal: DuetSidebar handoffs view + entry row, CaptainPeerMailbox/DuetHandoffsView/useDuetHandoffsState, DuetRightPanelToggle unread dot
- [x] 5. Keep approvals rendering (CaptainPeerApprovalCard mobile, useCaptainPeerApprovalBannerItems web) — both surfaces verified OUTSIDE the mailbox; no move needed
- [x] 6. Tests: mobile + web done (approval + adapted polling tests kept; "no Handoffs row/entry" tests added). ChatView "narrow Profile" test fails at the thread-details-panel step — proven pre-existing (fails with web changes stashed; the `mailbox` toHaveBeenCalled assertion before it passes).
- [x] 7. i18n:generate (gt generate + vp fmt to the repo's collapsed style) + i18n:check pass; knip passes via check:changed.
- [x] 8. `vp run typecheck` passes (45/45); `check:changed origin/ksg/dev`: lint, knip, i18n, typecheck, test (6 files/38), react compiler all pass.
- [ ] 9. Final grep + report

## Notes

- Mobile: `useCaptainPeerMailbox` stays — CaptainPeerApprovalCard (rendered above the Duet composer in ThreadDetailScreen, not the mailbox) still reads it for pending approvals, so the 5s poll remains there. Deleted `unreadCaptainPeerCount`, `isIncomingCaptainPeerMessage`, `captainPeerStatusLabel` (only the removed inbox sheet / Handoffs row / header dot used them).
- ThreadHeader: `peerMessagingEnabled` prop dropped (only fed the mailbox read); profile button label is now always plain.
- Web: moved the 5s mailbox poll from the deleted `useDuetHandoffsUnreadSignal` into `useCaptainPeerApprovalBannerItems` — the signal hook's refresh fed the shared atom the banner reads, so dropping it would stale pending approvals while a Duet thread is open. Mobile parity: the approval card's `useCaptainPeerMailbox` still polls.
- Warm cache: kept the `captainPeerMailbox` mount in `duetWarmCache.ts` — it pre-warms the shared query the approval banner reads (general Duet atom warming, not a polling/unread helper). `apps/web/src/state/server.ts` `captainPeerMailboxIdleTtlMs: 0` stays for the same reason.
- client-runtime atoms (`captainPeerSend/Read/Refresh`) untouched: server methods still exist; retiring notes server-side is a later step per the brief.
- This progress note is an agent scratch file; AGENTS.md says not to commit those, but the task brief asked to keep one in the worktree and commit per step. Kept it (formatted) per the brief — drop it before merging if preferred.
