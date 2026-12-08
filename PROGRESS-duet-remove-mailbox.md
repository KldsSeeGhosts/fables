# Progress: remove Duet mailbox UI

Task: remove the Duet notes/inbox mailbox on mobile + web; sent handoffs already show in the sender Duet's Tasks and incoming handoffs in the recipient thread's Queued list. Keep pending peer approvals visible. No server/contract changes.

Base: `28a1a0a9f3` (ksg/duet-panel-tasks-fix), branch `ksg/duet-remove-mailbox`.

## Steps

- [x] 1. Branch setup + `vp i`
- [ ] 2. Map all mailbox usage sites (mobile + web)
- [ ] 3. Mobile removal: DuetProfileHandoffs, CaptainPeerInbox route + sheet, ThreadHeader unread dot/tint, mailbox polling helpers
- [ ] 4. Web removal: DuetSidebar handoffs view + entry row, CaptainPeerMailbox/DuetHandoffsView/useDuetHandoffsState, DuetRightPanelToggle unread dot
- [ ] 5. Keep approvals rendering (CaptainPeerApprovalCard mobile, useCaptainPeerApprovalBannerItems web) — verify/move surfaces
- [ ] 6. Tests: remove/update deleted-code tests; add "no Handoffs row/entry" tests; approval tests pass
- [ ] 7. i18n:generate + i18n:check, knip via check:changed
- [ ] 8. `vp run typecheck` + `vp run check:changed origin/ksg/dev --timeout 3600`
- [ ] 9. Final grep + report

## Notes

- (fill in as I go)