# Progress: remove Duet mailbox UI

Task: remove the Duet notes/inbox mailbox on mobile + web; sent handoffs already show in the sender Duet's Tasks and incoming handoffs in the recipient thread's Queued list. Keep pending peer approvals visible. No server/contract changes.

Base: `28a1a0a9f3` (ksg/duet-panel-tasks-fix), branch `ksg/duet-remove-mailbox`.

## Steps

- [x] 1. Branch setup + `vp i`
- [x] 2. Map all mailbox usage sites (mobile + web)
- [x] 3. Mobile removal: DuetProfileHandoffs, CaptainPeerInbox route + sheet, ThreadHeader unread dot/tint, dead mailbox helpers
- [x] 4. Web removal: DuetSidebar handoffs view + entry row, CaptainPeerMailbox/DuetHandoffsView/useDuetHandoffsState, DuetRightPanelToggle unread dot
- [x] 5. Keep approvals rendering (CaptainPeerApprovalCard mobile, useCaptainPeerApprovalBannerItems web) — both surfaces verified OUTSIDE the mailbox; no move needed
- [~] 6. Tests: mobile done; web done (approval + adapted polling test kept, "no Handoffs entry" added). ChatView "narrow Profile" test fails at the thread-details-panel step — proven pre-existing (fails with web changes stashed; the `mailbox` toHaveBeenCalled assertion before it passes).
- [ ] 7. i18n:generate + i18n:check, knip via check:changed
- [ ] 8. `vp run typecheck` + `vp run check:changed origin/ksg/dev --timeout 3600`
- [ ] 9. Final grep + report

## Notes

- Mobile: `useCaptainPeerMailbox` stays — CaptainPeerApprovalCard (rendered above the Duet composer in ThreadDetailScreen, not the mailbox) still reads it for pending approvals, so the 5s poll remains there. Deleted `unreadCaptainPeerCount`, `isIncomingCaptainPeerMessage`, `captainPeerStatusLabel` (only the removed inbox sheet / Handoffs row / header dot used them).
- ThreadHeader: `peerMessagingEnabled` prop dropped (only fed the mailbox read); profile button label is now always plain.
- Web: moved the 5s mailbox poll from the deleted `useDuetHandoffsUnreadSignal` into `useCaptainPeerApprovalBannerItems` — the signal hook's refresh fed the shared atom the banner reads, so dropping it would stale pending approvals while a Duet thread is open. Mobile parity: the approval card's `useCaptainPeerMailbox` still polls.
- Warm cache: kept the `captainPeerMailbox` mount in `duetWarmCache.ts` — it pre-warms the shared query the approval banner reads (general Duet atom warming, not a polling/unread helper). `apps/web/src/state/server.ts` `captainPeerMailboxIdleTtlMs: 0` stays for the same reason.
- client-runtime atoms (`captainPeerSend/Read/Refresh`) untouched: server methods still exist; retiring notes server-side is a later step per the brief.