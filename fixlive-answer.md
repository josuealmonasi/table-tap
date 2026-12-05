# Staff live refresh sweep

Worktree `codex/sweep-fixlive` at `0a0e9ac1`.

| Finding | Fix | File and line | Regression test |
| --- | --- | --- | --- |
| 1 | Checks connectivity and draft state at dispatch. Keeps one pending refresh until the waiter cart, note, or POS item draft closes and the browser is online. | `src/hooks/useStaffLiveRefresh.ts:28`, `src/components/dashboard/waiter/TableOrderScreen.tsx:99`, `src/components/dashboard/pos/PosScreen.tsx:129` | `src/hooks/__tests__/staff-live-refresh.react-component.spec.tsx:217` |
| 3 | Batches local success and its stock notices through the same page coordinator. Tables & QR skips counter orders. | `src/hooks/useStaffLiveRefresh.ts:56`, `src/hooks/useStaffLiveRefresh.ts:104`, `src/hooks/usePosCharge.ts:247`, `src/hooks/useLiveTableStatuses.ts:8` | `src/hooks/__tests__/staff-live-refresh.react-component.spec.tsx:236` |
| 4 | Debounces for 400 ms with a 2 s bound while eligible. Queues one follow-up during a refresh and waits for a successful channel rejoin before catching up. | `src/hooks/useStaffLiveRefresh.ts:26`, `src/hooks/useStaffLiveRefresh.ts:75`, `src/hooks/useStaffLiveRefresh.ts:111` | `src/hooks/__tests__/staff-live-refresh.react-component.spec.tsx:255` |
| 7 | Keeps the item edit and typed note mounted after menu removal. Disables Update and says in English or Spanish that the item is no longer for sale. | `src/components/dashboard/pos/PosScreen.tsx:239`, `src/components/dashboard/pos/PosScreen.tsx:371` | `src/components/dashboard/pos/__tests__/staff-live-screens.react-component.spec.tsx:58` |
| 8 | Reads the waiter table list and the till’s held-cash count every 30 s while visible, on tab return, and on reconnect. Both reads use staff membership and update the UI without a server page render. | `src/hooks/useStaffLiveValue.ts:10`, `src/app/api/table-order/route.ts:29`, `src/app/api/cash-shift/route.ts:17` | `src/components/dashboard/pos/__tests__/staff-live-screens.react-component.spec.tsx:78` |
| 9 | Reloads counter pickup through the staff-scoped orders query on rejoin or tab return. Reapplies inserts, updates, and removals received while the read was in flight. | `src/hooks/useCounterPickup.ts:32`, `src/hooks/useCounterPickup.ts:55`, `src/hooks/useCounterPickup.ts:102` | `src/hooks/__tests__/counter-pickup-recovery.react-component.spec.tsx:40` |

All six regression cases failed on the baseline and passed after the fixes. The render-count tests cover the paired local and live notices, counter orders on Tables & QR, and repeated channel errors. The 2 s bound deliberately refreshes during a continuous event stream that could leave main waiting indefinitely.

`npx tsc --noEmit` and `npx vitest run --configLoader runner` both exited 0. Vitest passed 6,751 tests across 844 files.
