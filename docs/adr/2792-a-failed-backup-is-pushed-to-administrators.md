# 2792. A failed backup is pushed to administrators

- Status: Accepted (amends [2222](2222-push-deliveries-through-the-outbox-from-the-notification-rows.md))
- Date: 2026-12-25

## Context
System notices were not pushed "because they have no instant mail either". A failed backup does mail administrators at
once. On a server without mail the bell inside the app was the only sign.

## Decision
- `backup_failed` is pushed to the devices where an administrator turned push on. The text is fixed and names no host, path
  or error.
- It ignores the chosen kinds (`PUSH_ALWAYS_TYPES`). People who saved a choice before would otherwise never get it and not
  know. "Send push notifications" off still stops it.
- The other system notices stay in the bell.

## Alternatives
- **A new kind with a checkbox**: every saved choice would lack it, and only administrators could use it.

## Consequences
- One push per problem and device, like the notification.

## References
- packages/shared/src/push.ts, apps/server/src/push/deliver.ts, backup/monitor.ts
