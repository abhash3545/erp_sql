# Progress

## Done
**Part 1: foundation.** NestJS + Prisma + PostgreSQL skeleton, environment validation,
common error format, security headers, health checks, `organizations` and `locations`
tables with database constraints, tests.

**Part 2: login and permissions.** Argon2id passwords, database sessions (8 h idle, 24 h
maximum), lockout after 5 failures, employees, configurable role permissions, append-only
audit log, Owner setup command. Screens connected: login, password, employees,
permissions, audit log.

Rules: only the Owner gives app access, changes roles, resets passwords or edits
permissions. Other screens must add server permission checks as their APIs are built.

Not built yet: password recovery without the Owner, two-factor login, assigning an
employee to an outlet (needs location APIs), editing employee details from the screen.

**Part 3: master data.** Company, warehouses, godowns, outlets, grades, feed types, products
and customers, with screens, duplicate warnings, CSV export and audit entries. Sales
Executives see only their assigned customers; Outlet Managers only their outlet's.

**Part 4: pricing and stock.** Append-only price history (customer, outlet, category) with
date-based lookup. Stock ledger with balances that can never go negative (checked by the
database, safe when two people act at once). Stock receipts and opening stock (finished
goods arrive by receipt: manufacturing and purchases are out of scope), damage and expiry,
physical counts, and transfers with submit, approve, receive and recorded differences.
Approver must differ from creator unless Owner. Outlet Managers are limited to their outlet.

Not built in Part 3: customer Excel import, opening balances and outstanding (need
accounting), visits and follow-ups, territory master, paging for long lists,
rename or deactivate for grades and feed types.

Not yet verified: `npm run db:migrate` (Prisma native engine) and `docker compose`.
The migration SQL itself is applied and tested by the test suite.

## Decisions
- Warehouses, godowns and outlets are one `locations` table with a `type`, so stock and
  accounts reference a single key.
- One central warehouse per organization, enforced by the database.
- Prisma 6 with `engineType = "client"` (pg driver adapter).
- The frontend lives in `web/` and is served by the backend (same origin, so no CORS).
- Product weights are stored in grams so unit conversion is exact.

## Open
- The project brief received ends at section 22, at "Input". The rest is needed.
- `npm audit`: high-severity advisories in Prisma CLI dependencies and others in the
  test tooling. Recheck before deployment.

## Scope change
Purchases and suppliers are excluded for now (owner's decision). Stock enters by receipt.

## Proposed order (remaining)
5. Accounting core: chart of accounts, financial years, journals, ledgers, opening balances
6. Orders, approvals and credit control; dispatch; invoices and GST
7. Customer receipts, sales returns and credit notes, expenses, cash and bank
8. Reports, Excel and PDF export, customer import, visits, targets
9. Hardening, backups, deployment

## Old order (superseded)
4. Visits, follow-ups, territories
5. Accounting core (chart of accounts, financial years, journals)
6. Inventory ledger and transfers
7. Pricing, orders, credit control
8. Dispatch, invoicing, GST
9. Purchases and suppliers
10. Payments, expenses, reports, exports

## Parts 5 and 6 (accounting, orders, dispatch, invoices) — 84 tests pass
- Migrations `20261216000000_accounting`, `20261217000000_orders_invoices` (apply cleanly from scratch with psql in order; `prisma migrate deploy` still not confirmed on the owner's Mac).
- Accounting: financial years (Owner), chart of accounts, vouchers (receipt, payment, expense, contra, journal), reversal, opening balances, customer outstanding with FIFO ageing, trial balance, ledger, day book, P&L, balance sheet. Entries are balanced by a deferred DB trigger and are append-only. Stock receipts, damage and counts post stock value when a cost is known.
- Orders: draft, submit, approve with credit-limit check from the ledger (authorised override logged), return, reject, cancel, rate-change log, approved rates kept.
- Dispatch: partial, vehicle and driver, short delivery returns bags to stock, race-safe against over-dispatch.
- Invoices: CGST/SGST or IGST by place of supply, round-off, amount in words, PDF, cancel by reversal, credit notes with optional restock, GST summary.
- Frontend: order form, order detail with the whole workflow, approvals list, invoices list and view, accounts vouchers, chart, ledgers, reports, credit control. Browser check at 1280 and 390 px: no console errors, balance sheet difference 0.
- Not built: purchases (out of scope), customer receipts screen polish, bank reconciliation, expenses approval, visits, targets, Excel/PDF report export, customer import, password recovery, 2FA, paging.
- Open for the CA: GST rate and HSN for feed (HSN 2309 is often 0%), tax invoice versus bill of supply rule (currently: bill of supply when no tax is charged), COGS method (weighted average).
- After `npm run build`, restart the server (the page security hashes are read at start-up).

## Part 7 (receipts, visits, targets, reports) — 89 tests pass
- Migration `20261218000000_sales_team`: visits, sales_targets.
- Payments: customer receipts (cash or bank, mode, reference) post to the customer's account, so outstanding and ageing update at once.
- Visits and follow-ups (executives see only their own), sales targets with achievement from invoices less credit notes, executive performance, territories (from the executive's territory and customers), customer history, customer payments, customer ageing.
- Reports: owner, sales head, my reports, warehouse, outlet, outlet comparison, each with date range and CSV export. Audit log screen (Owner).
- Not included: Purchases and Supplier payments (planned for a later phase), bank reconciliation, expense approval flow, Excel and PDF export of reports (CSV only), customer import, password recovery, 2FA.
- Test note: suites share one database; each suite that touches the ledger truncates the ledger, invoice and price tables first.

## Part 14 (manual order rates, narration)
- Order lines take the rate typed by the person creating the order. The price list is now only a fallback for API callers that send no rate.
- Orders have an editable narration (anyone who can see the order; every change logged as an order event and audit row).
- Invoices copy the order narration at issue time (new column `invoices.narration`, migration 20261219000000_narration). It can be edited on a live invoice and hidden when printing or opening the PDF (`?narration=0`).
- Part 15: Sales Head can create orders and log visits (migration 20261220000000_sales_head_create).
- Part 16: only Accountant (and Owner) creates customers; sales roles may order for and visit any customer; Accounts Manager edits submitted orders (migration 20261221000000_customer_rules).
- Part 17: new visual design (teal and maize palette, Bricolage Grotesque and Public Sans, new shell, login page), render.yaml, docs/DEPLOY.md, scripts/publish-to-github.sh.

## Part 18: Purchases, input tax credit and payables (migration 20261224000000_purchases)
- Suppliers (GSTIN/state/PAN checks), purchase bills (finished feed goes into stock at cost; raw material, freight and other items go to an expense or fixed-asset account), input CGST/SGST/IGST accounts, supplier payments (cash/bank), payables ageing, supplier statement, debit notes (partial or full return, stock and tax reversed in proportion), cancellation by reversing entry.
- Rules enforced: same supplier invoice cannot be booked twice; unregistered suppliers cannot charge GST; tax marked "not claimable" is added to cost; posted bills cannot be edited or deleted (database trigger); only Accounts Manager/Owner cancel or issue debit notes.
- Reports: GST payable summary (sales tax less input credit, statutory set-off order, ledger tie-out), purchase register, input credit register. Profit and loss and balance sheet pick purchases up from the ledger (raw material purchases = account 5100; closing raw material stock can be booked by journal to account 1210).
- NOT covered (needs your CA / later): reverse charge, import of goods, e-invoice, e-way bill, TDS/TCS, ITC reversal rules 42/43, opening ITC balance, GSTR-2B matching, filing on the GST portal, raw material stock tracking in kg.
- Tests: 108 passing.

## Part 19: Payroll (migration 20261225000000_payroll)
- Salary structure per employee (basic, HRA, allowance, PF/ESI flags, professional tax and TDS per month, UAN, ESI no., PAN, bank details). A pay change adds a new row from a chosen date; old rows are never edited.
- Monthly payroll run: draft for all active employees with a salary (joiners are prorated), days paid / overtime-bonus / advance recovery editable in the draft, then posted (Accounts Manager or Owner only) as one balanced journal entry: salary expense, employer PF+ESI expense, salary payable, PF, ESI, professional tax and TDS payables, and advance recovery. After posting the lines cannot change (database trigger).
- Pay salary (cash or bank), cancel a payroll (reverses salary and payment entries), payslip PDF, salary register, PF sheet, ESI sheet, bank payment sheet (CSV), statutory dues balances, employee advances with monthly recovery.
- Rates editable under Payroll, Rates: PF 12%/12% on basic up to a Rs 15,000 ceiling; ESI 0.75%/3.25% when monthly gross is up to Rs 21,000 (rounded up to the next rupee). Professional tax and TDS are typed per employee because state slabs and tax position differ. THESE DEFAULTS MUST BE CONFIRMED BY YOUR CA.
- Not covered: attendance capture, leave balances, full and final settlement, gratuity, bonus Act calculation, TDS computation from tax slabs and declarations, Form 16, ECR/ESI portal file formats, labour-law registers, filing. Paying PF/ESI/PT/TDS to the authorities is done with a Payment voucher against the matching payable account.
- Tests: 125 passing.

## Part 20: Aadhaar, PAN and profile pictures (migration 20261226000000_employee_identity)
- My profile page (click your name in the sidebar): add or change a picture (cropped and shrunk to 256 px in the browser, stored in the database, 64 KB limit, JPEG/PNG/WebP checked by content), and enter your own Aadhaar and PAN.
- Aadhaar must be 12 digits with a valid check digit; PAN format is checked; the same number cannot be recorded for two employees.
- The Employees list shows only the last four Aadhaar digits. Full numbers are shown to the person themself and to holders of employees.edit through an "ID details" panel; each such view is written to the audit trail, and the audit trail never stores a full Aadhaar number.
- Payslips and the salary screen use the employee's PAN when no payroll PAN was entered.
- NOT done: Aadhaar and PAN are stored as plain text in the database (protected by access control and the database login, not encrypted). Before real use, enable encrypted database storage at your host and ask your CA or lawyer about Aadhaar storage rules. Aadhaar offline verification and PAN verification against government records are not included.
- Tests: 130 passing.

## Part 21: Employee HR record (migration 20261227000000_employee_hr)
- Each person's page (My profile) and the Employees > Full record page now hold: date of birth, gender, blood group, UAN, ESI number, current and permanent address, emergency contact, bank account (holder, number, IFSC), nominees for PF and gratuity, and documents.
- HR-managed fields (only people with employees.edit): joining date, stage (probation / confirmed / notice period), status, reports-to, last working day and reason. Reporting loops are refused; a person who leaves needs a last working day and loses access at once; coming back clears the leaving details.
- Nominee shares must add up to exactly 100% for PF and for gratuity.
- Documents: PDF, JPEG, PNG or WebP up to 1 MB, 20 per person, type checked by content. Opened only by the person and by employee managers (each such view is audit-logged). Files download as attachments.
- Documents with a "valid till" date appear on the dashboard 30 days before they end (HR sees everyone's, others see their own).
- Payroll uses the profile UAN, ESI number and bank details when the salary structure has none; payslips too.
- The audit trail masks the bank account (last four digits only).
- NOT done: reporting manager is recorded and shown but does not yet change who approves what; Aadhaar, PAN and bank details are not encrypted at rest; documents live in the database (fine for testing, move to file storage for large volumes).
- Tests: 139 passing (9 new).

## Part 22: Operations, CRM, accounting extras and exports (migrations 20261228000000_operations, 20261228000100_asset_accounts)
One package for everything below. All of it is for testing with dummy data.

**HR**
- Attendance & leave module. Leave types (CL 12, SL 7, EL 15, LWP by default), holidays, weekly off (Payroll, Rates), leave balances, requests (reporting manager or anyone with attendance.approve decides, never your own), daily attendance sheet, monthly summary. Approved leave writes attendance rows.
- Payroll uses attendance: anyone with attendance marked in the month is paid for the payable days; others are paid the full month. If some days are unmarked, starting payroll stops and names the people, unless you choose "count missing days as present".
- Reporting manager now approves leave. (Orders and other approvals still follow roles.)

**Inventory and dispatch**
- Reorder levels with Low alerts and suggested order; physical count sheets (many products, draft then posted once to adjust stock and books) and a count-difference report.
- Vehicles, drivers (licence expiry flagged), transport cost and e-way bill number (12 digits, typed by hand) per dispatch, trip cost per bag, delivery challan PDF with quantities and no rates, proof of delivery (receiver, note, optional photo up to 1 MB).

**CRM**
- Customer import from CSV (check first, all-or-nothing), shipping addresses (several per customer, one default), customers not ordering for N days, task list with due dates (leads can assign to others).
- Volume rebates: slabs on bags or rupees, per bag or percent, on everything or only above the threshold, per period. Settled once per customer after the period ends as a credit on the customer's account (Dr rebate expense, Cr customer). Invoices never show it.
- Payment reminder links (WhatsApp and SMS open with the text ready; nothing is sent automatically).

**Accounting**
- Bank reconciliation: paste statement lines, automatic and manual matching, record bank-only items (charges, interest), statement vs books with deposits in transit and outstanding payments.
- Cheque register: cheques taken through receipts or supplier payments are listed automatically; post-dated cheques can be registered and booked on clearing; a bounced cheque reverses its entry (customer owes again) and can book the bank charge.
- Expense claims (employee raises, approver decides, accounts pays from cash, petty cash or bank), petty cash account, fixed asset register with monthly depreciation (straight line or reducing balance, once per month, stops at residual value), TDS entries and deposit, year-end closing (profit and loss moved to retained earnings in a closing voucher; profit and loss reports ignore the closing voucher).
- GST working summaries laid out like GSTR-1 (B2B, B2C, credit notes, exempt, HSN) and GSTR-3B (outward, input credit, payable after set-off). IRN, acknowledgement number and date can be typed on an invoice and print on the PDF.
- Outlet daily cash closing (expected vs counted, difference needs a note), profit by customer, product and sales executive (average cost basis), owner's daily summary.
- Every list has Excel, CSV and PDF/Print buttons (PDF is the browser's Save as PDF from the print dialog).
- Daily summary by email: `npm run daily-summary` prints it and emails it only if SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM and MAIL_TO are set. Sending has not been tested against a real mail server. Schedule it with a Render cron job.

**NOT done / limits**
- No e-invoice or e-way bill portal connection (numbers are typed in), no GST portal filing, no portal JSON files, no TCS, no automatic WhatsApp/SMS sending, no bank statement file parsers (paste lines).
- Purchase input credit still assumes everything is claimable (rules 42/43 for exempt sales are not handled). Feed may be GST-exempt: confirm with your CA.
- Saved shipping addresses are not yet used on orders or invoices. Production costing is still parked.
- Aadhaar, PAN and bank details are still plain text in the database.
- Tests: 166 passing (15 suites). Part 22 screens load without errors in a browser check; not every button path was clicked by hand.

## Part 22 addendum: Discount voucher
- Accounts, Discounts allowed: Accounts Manager or Owner gives a customer a discount after the sale (customer, date, amount, reason; optional invoice link via API). Posts Dr Sales rebates (5200), Cr customer. The discount cannot exceed what the customer owes on that date. The invoice is unchanged and the customer statement shows "Discount allowed: reason". For GST-exempt feed there is no tax effect; if GST is ever charged, a post-invoice discount needs a credit note, confirm with your CA.
- Tests: 167 passing.

## Part 23: sales tools, cash-flow, raw materials (kg)

Migration `20261229000000_sales_finance_tools`. 16 suites, 171 tests pass; backend and web build clean; all new tabs opened in a browser with no errors.

Built:
- **Cost per bag, entered by hand** (Pricing > Cost per bag; table `product_costs`, one value per product per date). Profit analysis uses the cost effective on the invoice date and falls back to average stock cost where none is entered.
- **Rate prefill on the order form** from the existing price lists (customer price, then outlet, then category). Still editable; approver rate-change rules unchanged. Category/customer/outlet price lists and bag targets already existed before this part.
- **Collection targets** (Sales team > Targets) and **Board and incentive** tab: bags and collections against target per executive, incentive (₹ per bag + % of collections, only above a minimum bag achievement), overdue customers and amount per executive. Incentive is a calculation only; pay it through payroll.
- **Risk score** (Customers > Risk score): credit use, overdue share, fall in bags (last 60 vs previous 60 days), idle days, bounced cheques; shows the reasons. Weights are my starting values, not a validated model.
- **Cash-flow forecast** (Accounts): opening cash+bank, customer dues and supplier bills by due date, unbooked cheques, weekly closing balance. Assumes a chosen % of overdue dues is collected in week 1. Payroll, rent, tax and unentered expenses are NOT included.
- **Customer snapshot** (Customers): balance, overdue, room left, last order/invoice/payment/visit.
- **Bank statement CSV import** (Accounts > Bank reconciliation): reads date, description, debit/withdrawal, credit/deposit columns; lines are shown for checking before import. Tested only against my own sample layout, not real bank files.
- **Raw materials in kg**: materials, purchase orders, goods received (weight, deduction, moisture, net kg), issue to production (never below zero), stock adjustment (needs approve right), stock and movements, supplier rate comparison and monthly trend. Stock is tracked in kg only; purchase bills in rupees are still booked separately and are not linked to GRNs.

Not built / for your CA or later: TCS, input-credit reversal, a separate returns screen (credit notes with reason and restock cover returns), tracked daily cash-to-bank step (use a Contra voucher), enforcing that outlets cannot change head-office retail price. Transfers with receipt confirmation already existed.

### Addendum: three-copy invoice print
`GET /invoices/:id/pdf` now prints three pages: Original for recipient (customer), Duplicate for transporter, Triplicate for supplier (seller). Each shows the vehicle, driver and e-way bill number (entered on the dispatch). `?copies=customer|transporter|seller` (comma separated) prints chosen copies. Invoice screen has "Print all 3 copies" and one button per copy. Transporter copy has a driver signature line; customer copy a receipt signature line. There is no transporter name or GST number field, only vehicle and driver.

## Part 24: refinements
Migration `20261229000200_invoice_details`. 16 suites, 171 tests pass.
- **Invoice print redesigned** (`src/invoices/invoice-pdf.ts`): company header with phone/email, boxed invoice and transport details, bordered item table with per-line tax and amount, totals box, bank details, terms, signatory box. Three copies (customer, transporter, seller). Set bank details, phone, email and terms in Settings > Company (owner only). No logo yet.
- **Transporter name and GSTIN** on a dispatch (Dispatch > Transport), printed on the invoice.
- **Date range filter** (from/to) appears on every list that has a date column, next to search.
- **Order form**: type-to-find customer, "Repeat last order" button (quantities copied, rates come from the price list).
- **Alerts** on the dashboard: customers over credit limit, bounced cheques (30 days), cheques due, raw material at or below reorder level. Each person sees only what their permissions allow.
- **Backups**: `scripts/backup.sh` (gzip pg_dump, keeps 14, removes a failed file) and `scripts/restore.sh` (asks for YES). Restore was tested into a scratch database. Schedule backup.sh with cron on the server and copy files off the machine; a backup on the same disk is not safe.
- Test fix: an attendance test broke in late December because next-Monday leave falls in the next year's balance; it now asks for that year.

Not done: goods-received to purchase-bill link, role permission preview, plainer wording for every technical error, company logo, tidying duplicated helper code across controllers.

## Part 25: last refinements
Migration `20261229000300_grn_bill_logo`. 16 suites, 173 tests pass; builds clean; checked in a browser.
- **Goods received linked to purchase bills**: the bill form lists unbilled receipts from the chosen supplier (Tick to link; shows their value next to the bill's pre-tax total). A receipt can be on one bill only; cancelling the bill frees them. The Goods received tab shows "Not billed" or "Bill n". The link is for control and does not check quantities line by line.
- **Role preview** on Settings > Permissions: what menu items and tabs a role gets, following the ticks even before saving.
- **Plainer error messages** (`web/lib/api.ts` `friendly`): "customerId: unknown customer" shows as "Customer: unknown customer"; server faults, duplicates, missing records, permission and network problems get plain sentences. The detail of a 500 is still only in the server log.
- **Company logo** (Settings > Company, owner only; PNG or JPEG up to 300 KB), printed top left on every invoice copy. Stored in the database, so it is included in backups.
- **Shared helpers**: identical copies of today/date/rounding/NONE helpers across 18 controllers now come from `src/common/util.ts` and `src/common/dates.ts`. No behaviour change; the full test run passes. Helpers that differ (for example `gstr` r2, `hr` today) were left alone.

### Fix: unit on purchase bill lines
Raw material or other lines on the purchase bill form now have a Unit selector (kg, quintal, tonne, bag, litre, number, set, metre, service); the rate label follows the unit. Feed bag lines are always in bags. The unit is stored on the bill line, but the bill total is quantity times rate, so the quantity and rate must use the same unit; there is no automatic kg/quintal conversion.

## Part 26: automatic invoice, e-way bill at dispatch, success confirmation
Migration `20261230000000_auto_invoice`. 16 suites, 175 tests pass; builds clean.
- **Dispatch form** takes the e-way bill number (12 digits from the portal), transporter name and GSTIN; all print on the invoice. The system does not generate the e-way bill (that needs the GST portal).
- **Two owner settings, both off by default** (Settings > Company): create the invoice automatically when goods are dispatched; download the invoice PDF automatically after it is created. With auto invoicing on, the invoice is made right after the dispatch commits, dated the dispatch date, for the dispatched bags (not delivered bags). If it fails (for example the order has no approved rate) the dispatch stays and the screen says to create the invoice by hand. Audit action `INVOICE_CREATE_AUTO`.
- With auto download off, a green "Invoice created" bar with a **Download invoice (3 copies)** button appears after creating an invoice, and each invoiced dispatch has a Download link.
- **Success confirmation after every entry**: any save, change, approval, cancellation or removal shows a green message at the bottom of the screen for a few seconds ("Saved successfully. Number: ..."). It is raised by the shared request code, so it appears on every screen.
- Invoice creation logic moved into `InvoiceService` so the invoice screen and automatic invoicing use the same code.
- Caveat: once an invoice exists, recording a short delivery is blocked; use a credit note. That is why auto invoicing is off by default.

## Part 28 — Opening balances, phone first, Tally-style keyboard

**Opening balances** (Accounts > Opening balances; needs accounts approval rights)
- Customers (Dr receivable), suppliers (Cr payable — `supplierId` now accepted by `POST /accounting/opening-balances`) and any other ledger (cash, bank, loans, capital) from typed/pasted lines `kind, name, amount, Dr/Cr`. Names or codes are matched; unmatched lines are shown in red and block posting. The difference posts to "Opening balance equity".
- Double-post guard: a party with an un-reversed opening entry is refused unless "Post again anyway" is ticked. `GET /accounting/opening-balances` lists what was posted. Voucher reversal now carries `supplierId`.
- Finished feed stock: lines `SKU, location, bags, cost per bag` → existing OPENING stock documents (cost puts value in the books).
- Raw material stock: lines `material, location, kg` → quantity adjustments only (no money value; put value in the Inventory line of the ledger tab).
- Limits: multi-line stock/material posting is one request per line, so a mid-way failure leaves earlier lines posted (the screen says how many). Not tested: very large pastes, Excel files directly (paste or save as CSV).

**Keyboard (Tally-like)**: Ctrl/Cmd+K or Alt+G go-to search; Alt+letter jumps to screens; F4/F6/F7/F8/F9 shortcuts; Alt+N new entry; Enter moves to next field; ↑/↓ same column in tables; Ctrl+S save; Ctrl+Enter submit; Esc cancel/close; ? or F1 help. Not Tally's full voucher-mode key set. Browser/OS may reserve some combinations.

**Phone first**: bottom bar with the four most-used screens + More, 16px/44px fields and buttons, sticky save button, manifest for "Add to home screen" (no offline mode, no icons yet). Tables still scroll sideways rather than becoming cards.

## Part 29 — Print after creation, write-offs, auto codes

- **Print right after creation:** creating an invoice (from the order screen) now opens the browser print dialog for all 3 copies straight away; "Print invoice (3 copies)" and "Print all 3 copies" buttons also print without leaving the page. Needs the browser to allow it; CSP now permits a same-origin blob frame. Not tested with a physical printer, and Safari may open the PDF in a new tab instead of the dialog.
- **Balance write-off** (Accounts > Write-offs, accounts approval rights): clears all or part of what a customer owes (Dr Balances written off 6960) or what we owe a supplier (Cr Balances written back 4010). Never more than the balance, blank amount = whole balance, invoices/bills unchanged. Migration `20261231000000_write_off`. Reverse via the voucher reversal.
- **Auto codes:** employees `EMP-0001`, warehouse `WH-001`, godown `GD-001`, outlet `OUT-001`, product SKU `FD-001`, raw material `RM-001`, fixed asset `FA-001` (customers, suppliers, vouchers, invoices already numbered). The code fields are gone from the forms; the API still accepts a code if one is sent (imports). Existing rows keep their codes.
- **Not done:** invoice layout "like the attached PDF" — no PDF reached the session; layout unchanged until it is re-attached.

## Part 30 — Invoice redesigned to the familiar framed layout

Based on the sample PDF supplied (similar, not identical): framed A4 page; seller (logo, GSTIN, state name and code), consignee and buyer on the left; right-hand grid with Invoice No., e-Way Bill No., Dated, Delivery Note, Mode/Terms of Payment (credit days and due date), Reference (order no. and date), Buyer's Order No., Dispatch Doc No./date, Dispatched through (transporter), Destination (customer district), LR/RR No., Motor Vehicle No., Terms of Delivery (driver, transporter GSTIN); item grid (Sl, description, HSN, quantity in BAG, rate, per, amount) with CGST/SGST or IGST lines per rate and round off; total with bags; amount in words; HSN-wise tax summary with tax in words (tax invoices only); bank details; declaration (uses the company terms if set); authorised signatory; copy label (Customer / Transporter / Seller) and "This is a Computer Generated Invoice". Long item lists continue on further pages ("continued ..."). `src/common/states.ts` supplies state names.
- Not captured by the system today, so printed blank: Buyer's Order No., Other References, LR/RR No. The consignee is the same as the buyer (no separate ship-to address yet). Amounts print as "Rs." (the PDF font has no rupee sign).
- Checked by rendering a 1-item IGST invoice, a 3-item CGST/SGST invoice, a bill of supply, a 40-item invoice (3 pages) and a real invoice from the dev data. Not checked: a printed copy, or a very long narration/terms text.

## Part 31 — LR number and customer PO number
- Dispatch form has "LR / RR number"; order form has "Customer's own order / PO number". Both print in the matching boxes on the invoice (Bill of Lading/LR-RR No., Buyer's Order No.). Migration `20261231000100_lr_buyer_order`. Not yet: a separate ship-to (consignee) address, and the PO number cannot be edited after the order is created.
- Audit: opened every screen and tab of all 22 modules as the owner in a browser; none showed an error banner or a server error. This does not prove each form works with real data.


## Part 32 — MySQL / MariaDB edition

The whole backend now runs on MySQL 8 / MariaDB (the PostgreSQL edition is the previous zip). Tested on **MariaDB 10.11**: 16 suites, 178 tests pass; backup and restore tested; every screen of all 22 modules opened in a browser with no errors. **Not tested on Oracle MySQL 8** (same syntax is used, but I had no MySQL 8 server to run it on) and **not tested on Hostinger itself**.

What changed under the hood
- Prisma provider `mysql` with the MariaDB driver; IDs are time-ordered UUIDs (`uuid(7)`) so lists keep their entry order as before; `prisma/migrations` is rebuilt as 3 migrations (tables, rules, starting data) and applied by `npm run db:migrate` (`scripts/apply-migrations.js`). The original PostgreSQL migrations are kept in `prisma/_postgres_migrations`; `scripts/build-mysql-migrations.py` and `scripts/schema-to-mysql.py` regenerate the new ones.
- Rules kept in the database: all 106 CHECK rules, append-only and guarded tables (as triggers), and the "one live row" rules (one central warehouse, one live invoice per dispatch, one live supplier invoice number, one live payroll month, one default address) through unique keys on hidden flag columns.
- Raw SQL rewritten for MySQL (counters, stock upsert, locks, report totals, auto codes). A deadlock or write clash now answers "try again" (409) instead of an error.

Differences from the PostgreSQL edition (honest list)
1. The database no longer refuses an unbalanced journal entry written by hand with SQL. The app checks it twice (before saving and again from what was stored, inside the same transaction), so everything done through the app is still protected.
2. The "audit log cannot be emptied (TRUNCATE)" guard does not exist in MySQL. Updates and deletes of audit rows are still refused.
3. Text comparisons ignore capital letters (the normal MySQL setting), e.g. two suppliers' invoice numbers `ab1` and `AB1` count as the same, as before.
4. Cascading and "set null" foreign keys are replaced by "restrict" where a CHECK rule uses that column (MySQL does not allow both). Nothing in the app depended on them.
5. Raw-material stock changes now lock per material instead of per material and location (slightly less parallel, same correctness).
6. No automatic move of existing PostgreSQL data. Start with a new database, or ask for a data-copy script.
7. Hosting limit: the database user needs the TRIGGER right. Some shared hosts do not give it.
