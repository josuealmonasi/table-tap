# Rate limiter follow-up

Commit `abae39a811eb15ea0e286aae07063f3364a9a14f`
Bundle `/private/tmp/tt-rlfix.g5aE8U/rlfix.bundle`
The sandbox denied the worktree's Git index lock. The bundle contains the commit and its diff matches the worktree. The original branch remains at `08292966`.

1. `isTableLimited` forwards the optional `onError` policy and defaults to `"allow"`.
2. `isRateLimited` applies `onError` to any RPC result other than a finite non-negative integer.
3. Receipt email fails closed at the room, table, and order or payment counters. Status reads and printing allow counter errors.
4. Loyalty-card creation fails closed at the address, pass-nonce, and place counters.
5. Signup, resend, and password reset fail closed on canonical-inbox cooldown and daily cap errors, retaining their generic responses.
6. Coupon validation, checkout, and bill payment share ten coupon attempts per address per minute. The limiter fails closed, and payments without a coupon skip it.
7. Loyalty email removal uses `"allow"` after parsing the operation. Sending still uses `"refuse"`.

The pinned route list and exact-argument specs cover the changed policies.

- `npx vitest run --configLoader runner --no-cache` passed 6,895 tests in 861 files (exit 0). The default loader could not write through the dependency symlink.
- `npx tsc --noEmit -p .` and `git diff --check` passed (exit 0).
- The dependency symlink was removed before the commit. No push.
