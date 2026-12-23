# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document in `/users/{userId}` and its subcollections (`favorites`, `watchHistory`, `playlists`) belongs strictly to `userId == request.auth.uid`.
2. Users must be authenticated with verified email (`request.auth.token.email_verified == true`).
3. No unauthenticated or cross-user read, list, create, update, or delete is permitted anywhere in `/users/**`.
4. All document IDs (`userId`, `channelId`, `itemId`, `playlistId`) must match `^[a-zA-Z0-9_\-]+$` and stay within 128 characters.
5. Subcollection writes (`favorites`, `watchHistory`, `playlists`) require the parent `/users/{userId}` profile document to exist (`exists(...)`), enforcing the Master Gate invariant.
6. Immutable ownership (`uid` / `ownerId`, `channelId`, `itemId`, `playlistId`) and creation timestamps (`createdAt`) cannot be altered after creation.
7. Server timestamps (`request.time`) are strictly enforced on `createdAt`, `updatedAt`, and `watchedAt`.
8. Strict field allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update) block shadow/privilege fields (`role`, `isAdmin`, `verified`).

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated read/write**: `get('/users/u1')` with `auth = null`.
2. **Cross-user PII read**: `get('/users/u2')` while signed in as `u1`.
3. **Directory listing PII**: `list('/users')` as `u1` (must deny listing `/users` entirely).
4. **Unverified email write**: `create('/users/u1')` with `email_verified: false`.
5. **Privilege escalation / shadow field**: `create('/users/u1', { uid: 'u1', email: 'a@b.com', preferredQuality: '4k', isAdmin: true, createdAt: serverTime, updatedAt: serverTime })`.
6. **Owner UID spoofing**: `create('/users/u1/favorites/ch1', { ownerId: 'u2', ... })` while signed in as `u1`.
7. **Orphan subcollection write**: `create('/users/u1/favorites/ch1', ...)` before `/users/u1` exists.
8. **ID Poisoning (>128 chars or special chars)**: `create('/users/u1/favorites/' + 'a'.repeat(200), ...)`.
9. **Client-spoofed timestamp**: `create('/users/u1/favorites/ch1', { ..., createdAt: '2020-01-01T00:00:00Z' })`.
10. **Immutable field mutation**: `update('/users/u1', { uid: 'other', updatedAt: serverTime })` or modifying `createdAt`.
11. **Value poisoning / enum bypass**: `update('/users/u1', { preferredQuality: 'ultra_illegal_string'.repeat(50), updatedAt: serverTime })`.
12. **URL scheme injection on playlists**: `create('/users/u1/playlists/p1', { ..., streamUrl: 'javascript:alert(1)' })`.
