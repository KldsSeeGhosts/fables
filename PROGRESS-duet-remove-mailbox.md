# Progress: remove Duet mailbox UI

Task: remove the Duet notes/inbox mailbox on mobile + web; sent handoffs already show in the sender Duet's Tasks and incoming handoffs in the recipient thread's Queued list. Keep pending peer approvals visible. No server/contract changes.

Base: `28a1a0a9f3` (ksg/duet-panel-tasks-fix), branch `ksg/duet-remove-mailbox`.

## Steps

- [x] 1. Branch setup + `vp i`
- [x] 2. Map all mailbox usage sites (mobile + web)
- [x] 3. Mobile removal: DuetProfileHandoffs, CaptainPeerInbox route + sheet, ThreadHeader unread dot/tint, dead mailbox helpers
- [ ] 4. Web removal: DuetSidebar handoffs view + entry row, CaptainPeerMailbox/DuetHandoffsView/useDuetHandoffsState, DuetRightPanelToggle unread dot
- [ ] 5. Keep approvals rendering (CaptainPeerApprovalCard mobile, useCaptainPeerApprovalBannerItems web) — verify/move surfaces
- [ ] 6. Tests: mobile done (approval + polling tests kept, "no Handoffs row" added); web pending
- [ ] 7. i18n:generate + i18n:check, knip via check:changed
- [ ] 8. `vp run typecheck` + `vp run check:changed origin/ksg/dev --timeout 3600`
- [ ] 9. Final grep + report

## Notes

- Mobile: `useCaptainPeerMailbox` stays — CaptainPeerApprovalCard (rendered above the Duet composer in ThreadDetailScreen, not the mailbox) still reads it for pending approvals, so the 5s poll remains there. Deleted `unreadCaptainPeerCount`, `isIncomingCaptainPeerMessage`, `captainPeerStatusLabel` (only the removed inbox sheet / Handoffs row / header dot used them).
- ThreadHeader: `peerMessagingEnabled` prop dropped (only fed the mailbox read); profile button label is now always plain.
- Web decision pending: `useDuetHandoffsUnreadSignal`'s 5s poll also fed the shared mailbox atom the approval banner reads; removing it may stale approvals while a Duet thread is open. Plan: move the poll into `useCaptainPeerApprovalBannerItems` so approvals stay fresh (mobile parity).