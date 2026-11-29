# MyBible Supabase — Batch 2 status (2026-10-20)

MyBible connects to the existing **mybible** Supabase project. The public browser configuration uses a publishable/legacy anon key, never a service-role key.

## Current behavior

- Guests: device-only notes, bookmarks, and highlights in localStorage.
- Signed-in readers: user-scoped cloud study data, reading position and supported preferences.
- Personal note, bookmark and highlight writes are serialized and performed per verse. No full-table deletion is used.
- Signed-in reader data is backed up locally under a per-user key. Pending offline edits are reconciled on reconnection; unrelated remote verses are preserved.
- A signed-in reader can continue using a locally cached data copy when cloud reads are temporarily unavailable.
- Source columns are guarded by Row Level Security, verified against the live database on 2026-10-20.

## Important limitations

- Do not claim that real two-device synchronization is accepted until login, updates, offline editing, account switching, and conflict handling are tested using real test accounts.
- Guest (signed-out) study data on a device is **never uploaded automatically**, even into an empty account, because a shared device's guest data may belong to someone else. After sign-in the reader sees a prompt and reviews each item (see "Guest data import" below).
- Last edit to the same verse on two devices is resolved by cloud update ordering; user-facing conflict resolution is not yet implemented.
- The signed-in cloud backup is stored on the browser device, so users should protect their devices.
- Never bulk-clear personal study tables or disable RLS to work around synchronization errors.
- NKJV Scripture remains license-locked; this cloud integration does not change content licensing.

## Verification

GitHub Actions runs `scripts/test-cloud-sync.mjs` on backend/auth changes, covering per-verse writes, deletion, queued updates, offline persistence, and recovery. Browser smoke/regression tests cover Reader behavior. The live database table/RLS inspection is read-only, and no existing user records were modified during this rollout.

## Remaining Batch 2 acceptance

1. Test registration/email verification/login/logout/password recovery.
2. Test two-device updates and reconnection with dedicated dummy accounts.
3. ~~Implement an explicit, reviewable guest-to-account import~~ — done 2026-11-29 (see below); still to be tried with a real account.
4. ~~Verify privacy and account-switch isolation, resolve remaining cloud preference integration gaps~~ — implemented 2026-11-29 (see below); confirm with the manual checklist.

## Guest data import (2026-11-29)

- After sign-in, if this device holds guest notes/bookmarks/highlights that differ from the account, a small prompt offers **Review**. My Account → *Import device study data* opens the same screen.
- Each item is listed: **new** items are pre-ticked and can be unticked; items that **differ** default to *Keep account version*, with *Use device version* or (notes only) *Keep both* (account text, then device text under a divider). Identical items are counted but not listed.
- Nothing is written until *Import selected*. *Not now* remembers that exact guest dataset for this account, so the prompt only returns if guest data changes.
- The device's guest copy is kept unless the reader ticks *Remove the guest copy from this device after import*.
- Covered by `scripts/test-cloud-sync.mjs` (logic) and `scripts/smoke-guest-import.mjs` (browser, fake Supabase client — no live data touched).

## Account switching and preferences (2026-11-29)

- Signing in keeps this device's guest settings (theme, font/UI scale, audio speed and volume, reader background, reading position, mobile reader layout) aside under `mybible.guestPrefs`; signing out — or a session that has expired — puts them back. The next person on the device does not inherit the previous reader's settings or position.
- My Account has a **shared device** option: on sign-out it also removes that account's offline copy (`mybible.cloudBackup.<user id>`) and import decision from this device. If the device still holds unsynced changes it asks first. Normal sign-out keeps the offline copy.
- Cloud preferences: theme, font scale, UI scale, audio speed and reading position sync as before. **Audio volume and reader background** sync once `migrations/20261129_user_preferences_extras.sql` has been run in the SQL editor; until then they stay per device and the other preferences keep syncing (the app detects the missing columns and retries without them).
- Covered by `scripts/smoke-account-switch.mjs` (fake Supabase client, with and without the migration).

## Manual acceptance checklist (real accounts)

Use two dummy accounts (A, B) and two devices (phone, PC). Never use a real reader's account.

1. Signed out on the PC: set theme Sepia, open Psalm 23, add a note to Ps 23:1.
2. Sign in as A → the import prompt appears; choose *Not now*. Theme/position switch to A's settings.
3. My Account → *Import device study data* → import Ps 23:1. Confirm it appears on the phone after signing in as A there.
4. On the phone (A) edit the same note; on the PC reload → the phone's edit shows.
5. Turn the PC offline, edit a note, reconnect, reload → the edit reaches the cloud (check on the phone).
6. PC: sign out with *shared device* ticked → Sepia + Psalm 23 return; A's notes are not visible.
7. Sign in as B on the PC → none of A's notes, bookmarks, highlights or settings appear.
8. Registration, email verification, password reset email + `reset.html`, and sign-out all complete without errors.
9. (After running the migration) change volume and background as B on the PC → they appear for B on the phone.
