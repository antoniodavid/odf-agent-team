---
name: odoo-business-flows
description: "Use when implementing or extending an Odoo ERP business domain (Odoo 16-20): accounting/taxes, sales/pricelists, purchasing, stock/lots, mail/activities, portal, cron, settings, attachments, imports, HTTP controllers, or external APIs."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Business Flows

Do not re-implement standard ERP engines from memory. Locate and read the target core addon's models and tests in the local checkout first (e.g., `addons/account/`, `addons/sale/`, `addons/purchase/`, `addons/stock/`, `addons/mail/`, `addons/portal/`).

When `odoo-inspect` is in `PATH`, map UI entrypoints, background jobs, HTTP endpoints, and system parameters before writing code with `odoo-inspect --format text actions <model> --only-local`, `automations [--model <m>] [--summary | --section crons,mail_templates,base_automations,wizards]`, `routes [--summary]` (resolves imported path constants), and `config [--summary]` (version-aware Odoo 16–20 `ir.config_parameter` API; `automations`/`routes`/`config` default to local addons).

## Cross-Cutting ERP Invariants

- **Reuse core engines**: call Odoo's existing tax, fiscal position, pricelist, currency conversion, stock move, and mail/activity APIs instead of hand-coding business math.
- **Money & rounding**: use `fields.Monetary` with explicit `currency_field`, `currency.round()`, and `float_compare` / `float_is_zero`. Never hardcode taxes, accounts, or currencies.
- **Company & date discipline**: pass explicit `company` and UTC/fiscal date when computing taxes, prices, or currency rates. Filter every query by company.
- **Idempotency on side effects**: guard RFQ/order/picking/invoice/email creation against retries and double clicks (unique keys, state checks, or natural-key lookup).
- **Check standard first**: confirm whether existing settings, automated actions, or standard modules already solve the flow before adding custom code.

## Domain Gotcha Routers (Progressive Disclosure)

Load only the reference matching your task, then verify exact method signatures in the checkout:

| Domain | Reference |
|---|---|
| Accounting, taxes, invoices, sales, pricelists, purchasing, stock, lots, products | `references/finance-and-trade-gotchas.md` |
| Mail/chatter, activities, portal access/tokens, cron jobs, settings, attachments, imports | `references/mail-portal-and-automation-gotchas.md` |
| HTTP/JSON controllers, REST endpoints, webhooks, OAuth2, external APIs | `references/controllers-and-integrations-gotchas.md` |
