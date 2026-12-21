# Odoo Security Audit Checklist

Use this checklist when implementing or reviewing sensitive models, approvals, controllers, or integrations.

## Authorization & Fail-Closed Behavior

- [ ] **Deleted/archived authority fails closed**: if a referenced approver user, group, or policy rule is deleted or archived, deny access instead of falling back silently to a broader group (unless explicitly scoped to legacy rows).
- [ ] **No manager bypass on explicit authority**: when a workflow assigns an explicit approver user or group, verify non-superuser managers outside that authority are still blocked.
- [ ] **Implied groups respected**: group membership checks use `has_group()` / `all_group_ids` (or equivalent verified in checkout), not only directly assigned IDs.
- [ ] **Multi-company enforced**: every business query, ACL/rule, and cross-record link enforces `company_id` compatibility (both read and write).

## Write, Unlink & Transition Guards

- [ ] **Protected field tampering blocked**: `write()` rejects direct edits to state, hashes, snapshots, ownership, or audit fields from non-superuser callers (including managers where forbidden).
- [ ] **Serialized state transitions**: critical transitions (approve, reject, consume, expire) lock/re-read the row (`SELECT ... FOR UPDATE` + invalidate/reread) so concurrent calls cannot double-execute or overwrite terminal states.
- [ ] **`unlink()` checks ACL before cleanup**: validate permissions first, treat empty recordsets as no-ops, and delete dependent `mail.thread` / `mail.activity.mixin` records via ORM so messages/followers/activities are cleaned up.

## Controllers & External Boundaries

- [ ] **Auth & CSRF**: verify `@http.route(..., auth=..., type=..., csrf=...)`; justify every `auth='public'` or `csrf=False` route explicitly and validate signatures/tokens with constant-time comparison (`hmac.compare_digest`).
- [ ] **Context sanitization**: strip `default_*` and untrusted context keys (`clean_context`) before programmatic record creation or sudo calls.
- [ ] **External URLs / SSRF**: validate schemes, resolve hosts, and block internal/loopback/metadata IP ranges before making outbound HTTP calls from user-configurable URLs.
- [ ] **No secret leaks**: verify logs, error messages, chatter posts, mail activity notes, and API responses omit credentials, tokens, and sensitive payloads.

## Required Negative Tests

- [ ] Restricted user denied (`AccessError`) on unauthorized read, write, unlink, and action call.
- [ ] Cross-company access denied.
- [ ] Tampering attempt on protected fields rejected.
- [ ] Deleted/inactive authority fails closed.
- [ ] Duplicate/replayed action handled idempotently or rejected cleanly.
