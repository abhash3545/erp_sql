-- Part 22: leave and attendance, stock counts, vehicles and delivery proof, CRM tasks and rebates,
-- bank reconciliation, cheques, expense claims, fixed assets, TDS records, year-end closing, outlet closing.
ALTER TYPE "voucher_type" ADD VALUE 'CLOSING';
ALTER TABLE "payroll_settings" ADD COLUMN "weekly_off" SMALLINT NOT NULL DEFAULT 0 CONSTRAINT "payroll_settings_weekly_off_ck" CHECK (weekly_off BETWEEN 0 AND 6);

-- ───── Leave and attendance ─────
CREATE TABLE "leave_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL,
  "code" VARCHAR(10) NOT NULL, "name" VARCHAR(60) NOT NULL, "days_per_year" DECIMAL(5,1) NOT NULL, "is_paid" BOOLEAN NOT NULL DEFAULT true, "is_active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "leave_types_pkey" PRIMARY KEY ("id"), CONSTRAINT "leave_types_days_ck" CHECK (days_per_year >= 0),
  CONSTRAINT "leave_types_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "leave_types_org_code_uq" UNIQUE ("organization_id","code"));
CREATE TABLE "leave_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "employee_id" UUID NOT NULL, "leave_type_id" UUID NOT NULL,
  "from_date" DATE NOT NULL, "to_date" DATE NOT NULL, "days" DECIMAL(4,1) NOT NULL, "half_day" BOOLEAN NOT NULL DEFAULT false,
  "reason" VARCHAR(300) NOT NULL, "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  "decided_by" UUID, "decided_at" TIMESTAMPTZ(3), "decision_note" VARCHAR(300), "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "leave_requests_status_ck" CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  CONSTRAINT "leave_requests_dates_ck" CHECK (to_date >= from_date AND days > 0),
  CONSTRAINT "leave_requests_emp_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE,
  CONSTRAINT "leave_requests_type_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("id") ON DELETE RESTRICT);
CREATE INDEX "leave_requests_emp_idx" ON "leave_requests"("employee_id","from_date");
CREATE TABLE "attendance" (
  "employee_id" UUID NOT NULL, "work_date" DATE NOT NULL, "status" VARCHAR(3) NOT NULL, "note" VARCHAR(200),
  "marked_by" UUID, "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "attendance_pkey" PRIMARY KEY ("employee_id","work_date"),
  CONSTRAINT "attendance_status_ck" CHECK (status IN ('P','A','HD','L','LWP')),
  CONSTRAINT "attendance_emp_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE);
CREATE INDEX "attendance_date_idx" ON "attendance"("work_date");
CREATE TABLE "holidays" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "holiday_date" DATE NOT NULL, "name" VARCHAR(100) NOT NULL,
  CONSTRAINT "holidays_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "holidays_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "holidays_org_date_uq" UNIQUE ("organization_id","holiday_date"));

-- ───── Stock counts, reorder levels, vehicles, drivers, delivery proof ─────
CREATE TABLE "reorder_levels" (
  "location_id" UUID NOT NULL, "product_id" UUID NOT NULL, "level_bags" INTEGER NOT NULL,
  CONSTRAINT "reorder_levels_pkey" PRIMARY KEY ("location_id","product_id"), CONSTRAINT "reorder_levels_ck" CHECK (level_bags >= 0),
  CONSTRAINT "reorder_levels_loc_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE CASCADE,
  CONSTRAINT "reorder_levels_prod_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE);
CREATE TABLE "stock_counts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "number" SERIAL NOT NULL, "location_id" UUID NOT NULL, "count_date" DATE NOT NULL,
  "status" VARCHAR(8) NOT NULL DEFAULT 'DRAFT', "note" VARCHAR(300), "created_by" UUID NOT NULL, "posted_by" UUID, "posted_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id"), CONSTRAINT "stock_counts_status_ck" CHECK (status IN ('DRAFT','POSTED')),
  CONSTRAINT "stock_counts_loc_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT);
CREATE UNIQUE INDEX "stock_counts_number_uq" ON "stock_counts"("number");
CREATE TABLE "stock_count_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "count_id" UUID NOT NULL, "product_id" UUID NOT NULL,
  "book_bags" INTEGER NOT NULL DEFAULT 0, "counted_bags" INTEGER NOT NULL,
  CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id"), CONSTRAINT "stock_count_lines_ck" CHECK (counted_bags >= 0),
  CONSTRAINT "stock_count_lines_count_fkey" FOREIGN KEY ("count_id") REFERENCES "stock_counts"("id") ON DELETE CASCADE,
  CONSTRAINT "stock_count_lines_prod_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT,
  CONSTRAINT "stock_count_lines_uq" UNIQUE ("count_id","product_id"));
CREATE TABLE "vehicles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "number" VARCHAR(20) NOT NULL, "kind" VARCHAR(40),
  "capacity_kg" INTEGER, "owner_name" VARCHAR(100), "is_active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id"), CONSTRAINT "vehicles_cap_ck" CHECK (capacity_kg IS NULL OR capacity_kg > 0),
  CONSTRAINT "vehicles_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "vehicles_org_num_uq" UNIQUE ("organization_id","number"));
CREATE TABLE "drivers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "name" VARCHAR(100) NOT NULL, "mobile" CHAR(10),
  "licence_no" VARCHAR(30), "licence_expiry" DATE, "is_active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "drivers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "drivers_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT);
ALTER TABLE "dispatches"
  ADD COLUMN "transport_cost" DECIMAL(12,2), ADD COLUMN "eway_bill_no" VARCHAR(20), ADD COLUMN "delivered_to" VARCHAR(100), ADD COLUMN "pod_note" VARCHAR(300),
  ADD COLUMN "vehicle_id" UUID, ADD COLUMN "driver_id" UUID,
  ADD CONSTRAINT "dispatches_cost_ck" CHECK (transport_cost IS NULL OR transport_cost >= 0),
  ADD CONSTRAINT "dispatches_eway_ck" CHECK (eway_bill_no IS NULL OR eway_bill_no ~ '^[0-9]{12}$'),
  ADD CONSTRAINT "dispatches_vehicle_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE SET NULL,
  ADD CONSTRAINT "dispatches_driver_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE SET NULL;
CREATE TABLE "dispatch_pod" (
  "dispatch_id" UUID NOT NULL, "content_type" VARCHAR(30) NOT NULL, "data" BYTEA NOT NULL, "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "dispatch_pod_pkey" PRIMARY KEY ("dispatch_id"), CONSTRAINT "dispatch_pod_size_ck" CHECK (octet_length(data) <= 1048576),
  CONSTRAINT "dispatch_pod_fkey" FOREIGN KEY ("dispatch_id") REFERENCES "dispatches"("id") ON DELETE CASCADE);

-- ───── CRM ─────
CREATE TABLE "customer_addresses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "customer_id" UUID NOT NULL, "label" VARCHAR(60) NOT NULL, "address" VARCHAR(500) NOT NULL,
  "district" VARCHAR(100), "state_code" CHAR(2) NOT NULL, "contact_name" VARCHAR(100), "mobile" CHAR(10), "is_default" BOOLEAN NOT NULL DEFAULT false, "is_active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_addresses_cust_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE);
CREATE UNIQUE INDEX "customer_addresses_default_uq" ON "customer_addresses"("customer_id") WHERE is_default AND is_active;
CREATE TABLE "tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "customer_id" UUID, "assigned_to" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL, "notes" VARCHAR(1000), "due_date" DATE NOT NULL, "status" VARCHAR(5) NOT NULL DEFAULT 'OPEN',
  "done_at" TIMESTAMPTZ(3), "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "tasks_pkey" PRIMARY KEY ("id"), CONSTRAINT "tasks_status_ck" CHECK (status IN ('OPEN','DONE')),
  CONSTRAINT "tasks_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "tasks_cust_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL,
  CONSTRAINT "tasks_emp_fkey" FOREIGN KEY ("assigned_to") REFERENCES "employees"("id") ON DELETE CASCADE);
CREATE INDEX "tasks_assigned_idx" ON "tasks"("assigned_to","status","due_date");
CREATE TABLE "rebate_schemes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "name" VARCHAR(100) NOT NULL,
  "from_date" DATE NOT NULL, "to_date" DATE NOT NULL, "basis" VARCHAR(6) NOT NULL, "mode" VARCHAR(8) NOT NULL, "applies" VARCHAR(5) NOT NULL,
  "category" VARCHAR(20), "is_active" BOOLEAN NOT NULL DEFAULT true, "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "rebate_schemes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rebate_schemes_ck" CHECK (to_date >= from_date AND basis IN ('BAGS','AMOUNT') AND mode IN ('PER_BAG','PERCENT') AND applies IN ('ALL','ABOVE')),
  CONSTRAINT "rebate_schemes_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT);
CREATE TABLE "rebate_slabs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "scheme_id" UUID NOT NULL, "threshold" DECIMAL(14,2) NOT NULL, "value" DECIMAL(10,2) NOT NULL,
  CONSTRAINT "rebate_slabs_pkey" PRIMARY KEY ("id"), CONSTRAINT "rebate_slabs_ck" CHECK (threshold > 0 AND value > 0),
  CONSTRAINT "rebate_slabs_scheme_fkey" FOREIGN KEY ("scheme_id") REFERENCES "rebate_schemes"("id") ON DELETE CASCADE,
  CONSTRAINT "rebate_slabs_uq" UNIQUE ("scheme_id","threshold"));
CREATE TABLE "rebate_settlements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "scheme_id" UUID NOT NULL, "customer_id" UUID NOT NULL, "bags" INTEGER NOT NULL, "sales" DECIMAL(14,2) NOT NULL,
  "rebate" DECIMAL(14,2) NOT NULL, "journal_entry_id" UUID NOT NULL, "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "rebate_settlements_pkey" PRIMARY KEY ("id"), CONSTRAINT "rebate_settlements_ck" CHECK (rebate > 0),
  CONSTRAINT "rebate_settlements_scheme_fkey" FOREIGN KEY ("scheme_id") REFERENCES "rebate_schemes"("id") ON DELETE RESTRICT,
  CONSTRAINT "rebate_settlements_cust_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT,
  CONSTRAINT "rebate_settlements_je_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT,
  CONSTRAINT "rebate_settlements_uq" UNIQUE ("scheme_id","customer_id"));

-- ───── Accounting extras ─────
CREATE TABLE "bank_statement_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "account_id" UUID NOT NULL, "txn_date" DATE NOT NULL,
  "description" VARCHAR(300) NOT NULL, "money_out" DECIMAL(14,2) NOT NULL DEFAULT 0, "money_in" DECIMAL(14,2) NOT NULL DEFAULT 0, "fingerprint" VARCHAR(64) NOT NULL,
  "matched_line_id" UUID, "matched_at" TIMESTAMPTZ(3), "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_statement_lines_amt_ck" CHECK ((money_out > 0) <> (money_in > 0)),
  CONSTRAINT "bank_statement_lines_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "bank_statement_lines_acct_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT,
  CONSTRAINT "bank_statement_lines_match_fkey" FOREIGN KEY ("matched_line_id") REFERENCES "journal_lines"("id") ON DELETE SET NULL,
  CONSTRAINT "bank_statement_lines_fp_uq" UNIQUE ("account_id","fingerprint"));
CREATE UNIQUE INDEX "bank_statement_lines_match_uq" ON "bank_statement_lines"("matched_line_id") WHERE matched_line_id IS NOT NULL;
CREATE TABLE "cheques" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "direction" VARCHAR(8) NOT NULL, "cheque_no" VARCHAR(20) NOT NULL,
  "bank_name" VARCHAR(100), "cheque_date" DATE NOT NULL, "amount" DECIMAL(14,2) NOT NULL, "customer_id" UUID, "supplier_id" UUID,
  "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING', "journal_entry_id" UUID, "bounce_charge" DECIMAL(10,2), "decided_on" DATE, "note" VARCHAR(300),
  "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "cheques_pkey" PRIMARY KEY ("id"), CONSTRAINT "cheques_amount_ck" CHECK (amount > 0),
  CONSTRAINT "cheques_dir_ck" CHECK (direction IN ('RECEIVED','ISSUED')),
  CONSTRAINT "cheques_status_ck" CHECK (status IN ('PENDING','DEPOSITED','CLEARED','BOUNCED','CANCELLED')),
  CONSTRAINT "cheques_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "cheques_cust_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT,
  CONSTRAINT "cheques_supp_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT,
  CONSTRAINT "cheques_je_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT);
CREATE INDEX "cheques_status_idx" ON "cheques"("organization_id","status","cheque_date");
CREATE TABLE "expense_claims" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "number" SERIAL NOT NULL, "organization_id" UUID NOT NULL, "employee_id" UUID NOT NULL, "claim_date" DATE NOT NULL,
  "account_id" UUID NOT NULL, "amount" DECIMAL(12,2) NOT NULL, "description" VARCHAR(300) NOT NULL, "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  "decided_by" UUID, "decided_at" TIMESTAMPTZ(3), "decision_note" VARCHAR(300), "approval_entry_id" UUID, "paid_entry_id" UUID, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "expense_claims_pkey" PRIMARY KEY ("id"), CONSTRAINT "expense_claims_amount_ck" CHECK (amount > 0),
  CONSTRAINT "expense_claims_status_ck" CHECK (status IN ('PENDING','APPROVED','REJECTED','PAID')),
  CONSTRAINT "expense_claims_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "expense_claims_emp_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT,
  CONSTRAINT "expense_claims_acct_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT);
CREATE UNIQUE INDEX "expense_claims_number_uq" ON "expense_claims"("number");
CREATE TABLE "fixed_assets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "code" VARCHAR(20) NOT NULL, "name" VARCHAR(150) NOT NULL,
  "purchase_date" DATE NOT NULL, "cost" DECIMAL(14,2) NOT NULL, "residual_value" DECIMAL(14,2) NOT NULL DEFAULT 0, "method" VARCHAR(3) NOT NULL,
  "life_years" DECIMAL(4,1), "wdv_rate" DECIMAL(5,2), "asset_account_id" UUID NOT NULL, "status" VARCHAR(8) NOT NULL DEFAULT 'ACTIVE', "disposed_on" DATE, "note" VARCHAR(300),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "fixed_assets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_assets_ck" CHECK (cost > 0 AND residual_value >= 0 AND residual_value < cost AND method IN ('SLM','WDV') AND status IN ('ACTIVE','DISPOSED')
    AND ((method = 'SLM' AND life_years > 0) OR (method = 'WDV' AND wdv_rate > 0 AND wdv_rate < 100))),
  CONSTRAINT "fixed_assets_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "fixed_assets_acct_fkey" FOREIGN KEY ("asset_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT,
  CONSTRAINT "fixed_assets_code_uq" UNIQUE ("organization_id","code"));
CREATE TABLE "depreciation_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "asset_id" UUID NOT NULL, "month" DATE NOT NULL, "amount" DECIMAL(14,2) NOT NULL, "journal_entry_id" UUID NOT NULL,
  CONSTRAINT "depreciation_entries_pkey" PRIMARY KEY ("id"), CONSTRAINT "depreciation_entries_ck" CHECK (amount > 0 AND EXTRACT(DAY FROM month) = 1),
  CONSTRAINT "depreciation_entries_asset_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id") ON DELETE RESTRICT,
  CONSTRAINT "depreciation_entries_je_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT,
  CONSTRAINT "depreciation_entries_uq" UNIQUE ("asset_id","month"));
CREATE TABLE "tds_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "organization_id" UUID NOT NULL, "supplier_id" UUID NOT NULL, "section" VARCHAR(10) NOT NULL,
  "deduction_date" DATE NOT NULL, "base_amount" DECIMAL(14,2) NOT NULL, "rate" DECIMAL(5,2) NOT NULL, "amount" DECIMAL(14,2) NOT NULL,
  "journal_entry_id" UUID NOT NULL, "deposit_entry_id" UUID, "challan_no" VARCHAR(30), "deposited_on" DATE, "note" VARCHAR(300), "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "tds_entries_pkey" PRIMARY KEY ("id"), CONSTRAINT "tds_entries_ck" CHECK (base_amount > 0 AND rate > 0 AND rate <= 100 AND amount > 0),
  CONSTRAINT "tds_entries_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT,
  CONSTRAINT "tds_entries_supp_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT,
  CONSTRAINT "tds_entries_je_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT,
  CONSTRAINT "tds_entries_dep_fkey" FOREIGN KEY ("deposit_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT);
ALTER TABLE "invoices" ADD COLUMN "irn" VARCHAR(64), ADD COLUMN "irn_date" DATE, ADD COLUMN "ack_no" VARCHAR(30);

CREATE TABLE "outlet_closings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "location_id" UUID NOT NULL, "closing_date" DATE NOT NULL, "opening_cash" DECIMAL(14,2) NOT NULL,
  "cash_in" DECIMAL(14,2) NOT NULL, "cash_out" DECIMAL(14,2) NOT NULL, "expected_cash" DECIMAL(14,2) NOT NULL, "counted_cash" DECIMAL(14,2) NOT NULL,
  "difference" DECIMAL(14,2) NOT NULL, "sales_total" DECIMAL(14,2) NOT NULL DEFAULT 0, "note" VARCHAR(300), "closed_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "outlet_closings_pkey" PRIMARY KEY ("id"), CONSTRAINT "outlet_closings_loc_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT,
  CONSTRAINT "outlet_closings_uq" UNIQUE ("location_id","closing_date"));

-- ───── New accounts ─────
INSERT INTO accounts (id, code, name, group_id, system_key, is_cash, is_bank)
SELECT gen_random_uuid(), v.code, v.name, g.id, v.sk, v.cash, false FROM (VALUES
 ('1010','Petty cash','1000','PETTY_CASH',true),
 ('1590','Accumulated depreciation','1500','ACC_DEP',false),
 ('2305','Staff claims payable','2000','CLAIMS_PAY',false),
 ('2310','TDS payable','2000','TDS_PAY',false),
 ('3003','Retained earnings','3000','RETAINED',false),
 ('5200','Sales rebates','5000','REBATE',false),
 ('6950','Depreciation','6000','DEPR_EXP',false)
) AS v(code,name,grp,sk,cash) JOIN account_groups g ON g.code = v.grp ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "module", "action")
  SELECT r.id, 'attendance', v.a FROM roles r JOIN (VALUES
    ('Accounts Manager','view'),('Accounts Manager','create'),('Accounts Manager','edit'),('Accounts Manager','approve'),
    ('Accountant','view'),('Accountant','create'),('Accountant','edit')
  ) AS v(rn,a) ON r.name = v.rn ON CONFLICT DO NOTHING;
