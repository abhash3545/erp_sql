CREATE TYPE "payroll_status" AS ENUM ('DRAFT', 'POSTED', 'CANCELLED');

CREATE TABLE "payroll_settings" (
  "organization_id" UUID NOT NULL,
  "pf_employee_rate" DECIMAL(5,2) NOT NULL DEFAULT 12,
  "pf_employer_rate" DECIMAL(5,2) NOT NULL DEFAULT 12,
  "pf_wage_ceiling" DECIMAL(12,2) NOT NULL DEFAULT 15000,
  "esi_employee_rate" DECIMAL(5,2) NOT NULL DEFAULT 0.75,
  "esi_employer_rate" DECIMAL(5,2) NOT NULL DEFAULT 3.25,
  "esi_gross_limit" DECIMAL(12,2) NOT NULL DEFAULT 21000,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("organization_id")
);
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "salary_structures" (
  "id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "effective_from" DATE NOT NULL,
  "basic" DECIMAL(12,2) NOT NULL,
  "hra" DECIMAL(12,2) NOT NULL,
  "other_allowance" DECIMAL(12,2) NOT NULL,
  "pf_applicable" BOOLEAN NOT NULL,
  "esi_applicable" BOOLEAN NOT NULL,
  "professional_tax" DECIMAL(10,2) NOT NULL,
  "tds_monthly" DECIMAL(10,2) NOT NULL,
  "uan" VARCHAR(20), "esi_number" VARCHAR(20), "pan" VARCHAR(10), "bank_account" VARCHAR(30), "ifsc" VARCHAR(11),
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "salary_structures_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "salary_structures_amounts" CHECK (basic >= 0 AND hra >= 0 AND other_allowance >= 0 AND professional_tax >= 0 AND tds_monthly >= 0)
);
CREATE UNIQUE INDEX "salary_structures_employee_id_effective_from_key" ON "salary_structures"("employee_id", "effective_from");
ALTER TABLE "salary_structures" ADD CONSTRAINT "salary_structures_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_structures" ADD CONSTRAINT "salary_structures_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER salary_structures_append_only BEFORE UPDATE OR DELETE ON "salary_structures" FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE "payroll_runs" (
  "id" UUID NOT NULL,
  "number" SERIAL NOT NULL,
  "organization_id" UUID NOT NULL,
  "month" CHAR(7) NOT NULL,
  "status" "payroll_status" NOT NULL DEFAULT 'DRAFT',
  "journal_entry_id" UUID,
  "payment_entry_id" UUID,
  "paid_at" DATE,
  "cancel_reason" VARCHAR(500),
  "created_by_id" UUID NOT NULL,
  "posted_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "posted_at" TIMESTAMPTZ(3),
  CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_runs_month" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE UNIQUE INDEX "payroll_runs_number_key" ON "payroll_runs"("number");
CREATE UNIQUE INDEX "payroll_runs_journal_entry_id_key" ON "payroll_runs"("journal_entry_id");
CREATE UNIQUE INDEX "payroll_runs_payment_entry_id_key" ON "payroll_runs"("payment_entry_id");
CREATE INDEX "payroll_runs_organization_id_month_idx" ON "payroll_runs"("organization_id", "month");
-- Only one live run per month.
CREATE UNIQUE INDEX "payroll_runs_one_live_month" ON "payroll_runs" ("organization_id", "month") WHERE status <> 'CANCELLED';
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_payment_entry_id_fkey" FOREIGN KEY ("payment_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_posted_by_id_fkey" FOREIGN KEY ("posted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "payroll_lines" (
  "id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "employee_code" VARCHAR(20) NOT NULL,
  "employee_name" VARCHAR(200) NOT NULL,
  "structure_id" UUID NOT NULL,
  "days_in_month" INTEGER NOT NULL,
  "days_paid" DECIMAL(4,1) NOT NULL,
  "basic" DECIMAL(12,2) NOT NULL, "hra" DECIMAL(12,2) NOT NULL, "other_allowance" DECIMAL(12,2) NOT NULL, "extra_earnings" DECIMAL(12,2) NOT NULL,
  "gross" DECIMAL(12,2) NOT NULL,
  "pf_employee" DECIMAL(12,2) NOT NULL, "pf_employer" DECIMAL(12,2) NOT NULL, "esi_employee" DECIMAL(12,2) NOT NULL, "esi_employer" DECIMAL(12,2) NOT NULL,
  "professional_tax" DECIMAL(12,2) NOT NULL, "tds" DECIMAL(12,2) NOT NULL, "advance_recovery" DECIMAL(12,2) NOT NULL,
  "net" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "payroll_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_lines_net" CHECK (net >= 0 AND days_paid >= 0 AND days_paid <= days_in_month)
);
CREATE UNIQUE INDEX "payroll_lines_run_id_employee_id_key" ON "payroll_lines"("run_id", "employee_id");
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "payroll_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Lines can change or go only while their run is still a draft.
CREATE FUNCTION payroll_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st payroll_status;
BEGIN
  SELECT status INTO st FROM payroll_runs WHERE id = OLD.run_id;
  IF st IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'payroll lines of a posted run cannot change'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_lines_guard BEFORE UPDATE OR DELETE ON "payroll_lines" FOR EACH ROW EXECUTE FUNCTION payroll_line_guard();
CREATE FUNCTION payroll_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'only a draft payroll run can be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'CANCELLED' THEN RAISE EXCEPTION 'a cancelled payroll run cannot change'; END IF;
  IF OLD.status = 'POSTED' AND (NEW.month <> OLD.month OR NEW.status = 'DRAFT') THEN RAISE EXCEPTION 'a posted payroll run cannot go back to draft'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_runs_guard BEFORE UPDATE OR DELETE ON "payroll_runs" FOR EACH ROW EXECUTE FUNCTION payroll_run_guard();

CREATE TABLE "employee_advances" (
  "id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "advance_date" DATE NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "monthly_recovery" DECIMAL(12,2) NOT NULL,
  "note" VARCHAR(300),
  "journal_entry_id" UUID NOT NULL,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_advances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "employee_advances_amount" CHECK (amount > 0 AND monthly_recovery > 0)
);
CREATE UNIQUE INDEX "employee_advances_journal_entry_id_key" ON "employee_advances"("journal_entry_id");
CREATE INDEX "employee_advances_employee_id_idx" ON "employee_advances"("employee_id");
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER employee_advances_append_only BEFORE UPDATE OR DELETE ON "employee_advances" FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Accounts
UPDATE accounts SET system_key = 'SALARY_EXP' WHERE code = '6100' AND system_key IS NULL;
INSERT INTO accounts (id, code, name, group_id, system_key, is_cash, is_bank)
SELECT gen_random_uuid(), v.code, v.name, g.id, v.sk, false, false FROM (VALUES
 ('1400','Employee advances','1000','EMP_ADV'),
 ('2300','Salary payable','2000','SALARY_PAY'),
 ('2301','PF payable','2000','PF_PAY'),
 ('2302','ESI payable','2000','ESI_PAY'),
 ('2303','Professional tax payable','2000','PT_PAY'),
 ('2304','TDS on salary payable','2000','TDS_SAL_PAY'),
 ('6150','Employer PF and ESI contribution','6000','STAT_EXP')
) AS v(code,name,grp,sk) JOIN account_groups g ON g.code = v.grp
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "module", "action")
  SELECT r.id, 'payroll', v.a FROM roles r JOIN (VALUES
    ('Accounts Manager','view'),('Accounts Manager','create'),('Accounts Manager','edit'),('Accounts Manager','approve'),
    ('Accountant','view'),('Accountant','create'),('Accountant','edit')
  ) AS v(rn,a) ON r.name = v.rn
  ON CONFLICT DO NOTHING;
