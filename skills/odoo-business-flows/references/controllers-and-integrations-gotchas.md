# HTTP Controllers & External Integration Gotchas

Verify route decorator parameters and JSON/HTTP response behavior in `odoo/http.py` of the target checkout (request types and dispatcher behavior evolve across Odoo 16–20).

## HTTP / JSON Controllers

- **Explicit auth & CSRF**: always set `auth=` (`'user'`, `'bearer'`, `'public'`, `'none'` — verify supported values in checkout; `auth='bearer'` requires `bearer_scope`) and never leave `csrf=False` on cookie-authenticated state-changing routes.
- **Route types & override rules**: route `type` is `'http'`, `'jsonrpc'`, or `'json2'` (`'json'` is a deprecated 19.0 alias of `'jsonrpc'`). Always re-decorate overridden routes with `@route()` — an empty `@route()` keeps parent arguments, while overriding `type` or loosening `readonly` is ignored/reverted with a warning.
- **Strict request validation**: validate HTTP methods, content types, required fields, types, and numeric bounds at the controller boundary. Return explicit status codes and structured error payloads without stack traces or internal secrets.
- **Do not bypass ORM security**: execute business operations as the authenticated user (or explicit bot user with minimal ACL), not `sudo()`.
- **No long LLM/external waits in Odoo workers**: offload slow operations asynchronously (queues, webhooks, external gateway) so Odoo HTTP workers never block indefinitely.

## QWeb PDF Reports

- **`_get_report_values` defaults**: custom report implementations must explicitly include `docs` / `doc_ids` / `doc_model` if the template reads them — they are not auto-added.
- **`t-lang` placement**: `t-lang` is only valid on a node that also carries `t-call` (otherwise QWeb raises a compile-time `SyntaxError`). Re-browse records in the target language only when the template reads translatable fields.

## External APIs, Webhooks & OAuth2

- **Inbound webhooks**: verify HMAC signatures with `hmac.compare_digest`, enforce timestamp/replay protection, and handle duplicate deliveries idempotently using an event/request ID.
- **Outbound requests**: set explicit connect/read timeouts, handle retries with backoff only for idempotent operations, and never retry non-idempotent POSTs blindly.
- **SSRF protection**: when target URLs can be configured by users or records, validate scheme (`https`), resolve DNS, and reject private/loopback/link-local/metadata IP ranges before connecting.
- **Decouple vendor payloads**: isolate external API schemas behind an adapter layer so vendor changes stay contained in one place and can be tested with recorded contract snapshots.
- **Credentials & logging**: redact `Authorization`, API keys, cookies, and tokens from all logs, error records, and audit trails.
- **Tests**: mock only the external network boundary (not your own controller/service); test invalid signatures, timeouts, duplicates, malformed payloads, and unauthorized callers.
