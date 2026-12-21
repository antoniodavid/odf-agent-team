# HTTP Controllers & External Integration Gotchas

Verify route decorator parameters and JSON/HTTP response behavior in `odoo/http.py` of the target checkout (request types and dispatcher behavior evolve across Odoo 16–20).

## HTTP / JSON Controllers

- **Explicit auth & CSRF**: always set `auth=` (`'user'`, `'bearer'`, `'public'`, `'none'` — verify supported values in checkout) and never leave `csrf=False` on cookie-authenticated state-changing routes.
- **Strict request validation**: validate HTTP methods, content types, required fields, types, and numeric bounds at the controller boundary. Return explicit status codes and structured error payloads without stack traces or internal secrets.
- **Do not bypass ORM security**: execute business operations as the authenticated user (or explicit bot user with minimal ACL), not `sudo()`.
- **No long LLM/external waits in Odoo workers**: offload slow operations asynchronously (queues, webhooks, external gateway) so Odoo HTTP workers never block indefinitely.

## External APIs, Webhooks & OAuth2

- **Inbound webhooks**: verify HMAC signatures with `hmac.compare_digest`, enforce timestamp/replay protection, and handle duplicate deliveries idempotently using an event/request ID.
- **Outbound requests**: set explicit connect/read timeouts, handle retries with backoff only for idempotent operations, and never retry non-idempotent POSTs blindly.
- **SSRF protection**: when target URLs can be configured by users or records, validate scheme (`https`), resolve DNS, and reject private/loopback/link-local/metadata IP ranges before connecting.
- **Decouple vendor payloads**: isolate external API schemas behind an adapter layer so vendor changes stay contained in one place and can be tested with recorded contract snapshots.
- **Credentials & logging**: redact `Authorization`, API keys, cookies, and tokens from all logs, error records, and audit trails.
- **Tests**: mock only the external network boundary (not your own controller/service); test invalid signatures, timeouts, duplicates, malformed payloads, and unauthorized callers.
