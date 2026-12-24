# Mail, Portal, Cron, Settings & Import Gotchas

Verify exact mixin signatures and cron/mail APIs in the target checkout (`addons/mail/`, `addons/portal/`, `odoo/addons/base/`).

## Mail, Chatter & Activities (`addons/mail/`)

- **Mixin prerequisite**: `mail.activity` creation requires `mail.thread` + `mail.activity.mixin` on the target model in modern Odoo (verify `mail.activity.create` in checkout).
- **Activity deduplication & lifecycle**: deduplicate pending activities per record/user/type; close activities whenever a record leaves its actionable state or is unlinked; reschedule cleanly on reopen.
- **No secrets or raw payloads in notes**: escape user-provided strings and keep credentials, raw arguments, and sensitive business payloads out of activity notes and chatter posts.
- **Best-effort side effects**: isolate non-critical notifications in a savepoint with logging when a notification failure must not roll back the core transaction.

## Portal & Access Tokens (`addons/portal/`)

- **Token checks**: reuse `portal.mixin` and constant-time token comparison. Never expose internal record IDs or unguarded sequential downloads to portal/public users.
- **Separate portal rules**: audit `ir.rule` for `base.group_portal` so customers can read only their own company-matching commercial documents.

## Scheduled Actions / Cron (`ir.cron`)

- **Batch & commit safety**: keep cron jobs idempotent, bounded per run (batch size/limit), and resilient to partial failures. Verify whether a cron method may safely run twice concurrently.
- **Timezones**: compute schedules and deadlines in UTC inside Python; convert to user timezone only for display.
- **External calls inside crons**: keep network timeouts tight and avoid holding long DB locks across slow HTTP calls.

## Settings (`res.config.settings`) & `ir.config_parameter`

- **Secrets boundary**: keep infrastructure/API credentials in environment compose files or dedicated encrypted storage — never store plaintext secrets in `ir.config_parameter` when avoidable.
- **Company-scoped vs global**: `ir.config_parameter` is global across companies; use company fields (`related='company_id.*'`) for multi-company settings.

## Attachments & Imports (`ir.attachment`)

- **Validate uploads**: check MIME type, size bounds, and ownership (`res_model`/`res_id`) before serving or parsing attachments.
- **Bulk imports**: validate rows atomically or report per-row errors clearly; prevent duplicate creation on re-import using natural keys or external IDs (`ir.model.data`).
