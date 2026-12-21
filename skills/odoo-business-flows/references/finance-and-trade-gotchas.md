# Finance, Sales, Purchasing & Stock Gotchas

Read the target core addon models and tests before extending these flows; exact method names shift across Odoo 16–20.

## Accounting & Taxes (`addons/account/`)

- **Never hand-roll tax math**: reuse `account.tax` computation helpers (check `compute_all` / tax totals helpers in the target checkout). Respect `round_globally` vs `round_per_line`, price-included taxes, and supplier/customer **fiscal position** mapping.
- **Multi-currency parity**: convert using the document's company, target currency, and explicit date (UTC) — watch out for inverted rates or missing rates on future/past dates.
- **Posted move immutability**: posted `account.move` entries cannot be freely edited; handle adjustments through credit notes/reversals or draft workflows.
- **No hardcoded IDs**: never hardcode account codes, tax IDs, journal IDs, or currencies; resolve via company-scoped configuration or XML metadata.

## Sales & Pricelists (`addons/sale/`, `addons/product/`)

- **Variants vs templates**: link transactional lines (sales, purchases, stock moves) to `product.product` (variant), not `product.template`.
- **Pricelists**: always compute prices through the target checkout's pricelist APIs with quantity, partner, UoM, company, and date so discounts/rules/UoM conversions stay consistent.
- **Order confirmation side effects**: confirming a `sale.order` may trigger procurement, stock moves, projects, or invoices; test downstream effects rather than asserting `state == 'sale'` alone.

## Purchasing (`addons/purchase/`)

- **Parity with `purchase.order.amount_untaxed`**: when estimating RFQ/approval totals before creating a PO, apply the vendor's fiscal position, active/company-matched tax metadata, currency conversion, and finite non-negative quantity/price checks.
- **Vendor bills vs PO/receipts**: account for partial receipts, 3-way matching, and UoM differences between purchase UoM and stock UoM.

## Stock, Lots & Traceability (`addons/stock/`)

- **Quantities & UoM**: compare stock quantities after converting to the product's base UoM (`_compute_quantity`) and using `float_compare` with product/UoM rounding.
- **Reservations & concurrent moves**: inspect existing move states (`draft`, `waiting`, `confirmed`, `assigned`, `done`, `cancel`) and validate source/destination location types and companies before proposing transfers.
- **Tracking (`lot`/`serial`)**: serial-tracked products require unique serials and unit quantities per move line; handle already-consumed or reserved lots as failure cases.
- **Avoid duplicate transfers**: enforce idempotency keys or natural-key checks before creating pickings/moves.
