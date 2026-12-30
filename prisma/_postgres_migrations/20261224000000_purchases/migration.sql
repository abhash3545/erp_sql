-- Purchases: suppliers, GST purchase bills with input tax credit, debit notes, payables.
ALTER TYPE "voucher_type" ADD VALUE IF NOT EXISTS 'PURCHASE_BILL';
ALTER TYPE "movement_type" ADD VALUE IF NOT EXISTS 'PURCHASE';
ALTER TYPE "movement_type" ADD VALUE IF NOT EXISTS 'PURCHASE_RETURN';

CREATE TYPE "purchase_status" AS ENUM ('POSTED', 'CANCELLED');
CREATE TYPE "purchase_line_kind" AS ENUM ('PRODUCT', 'ACCOUNT');

CREATE TABLE "suppliers" (
  "id" UUID NOT NULL,
  "number" SERIAL NOT NULL,
  "organization_id" UUID NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "contact_person" VARCHAR(200),
  "mobile" VARCHAR(15),
  "email" VARCHAR(200),
  "address" VARCHAR(500) NOT NULL,
  "state_code" CHAR(2) NOT NULL,
  "gstin" CHAR(15),
  "pan" CHAR(10),
  "payment_days" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "suppliers_number_key" ON "suppliers"("number");
CREATE INDEX "suppliers_organization_id_idx" ON "suppliers"("organization_id");
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "journal_lines" ADD COLUMN "supplier_id" UUID;
CREATE INDEX "journal_lines_supplier_id_idx" ON "journal_lines"("supplier_id");
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "purchase_bills" (
  "id" UUID NOT NULL,
  "number" SERIAL NOT NULL,
  "supplier_id" UUID NOT NULL,
  "supplier_name" VARCHAR(200) NOT NULL,
  "supplier_gstin" CHAR(15),
  "supplier_state_code" CHAR(2) NOT NULL,
  "supplier_invoice_no" VARCHAR(50) NOT NULL,
  "supplier_invoice_date" DATE NOT NULL,
  "bill_date" DATE NOT NULL,
  "due_date" DATE NOT NULL,
  "location_id" UUID NOT NULL,
  "place_of_supply" CHAR(2) NOT NULL,
  "status" "purchase_status" NOT NULL DEFAULT 'POSTED',
  "taxable" DECIMAL(14,2) NOT NULL,
  "cgst" DECIMAL(14,2) NOT NULL,
  "sgst" DECIMAL(14,2) NOT NULL,
  "igst" DECIMAL(14,2) NOT NULL,
  "round_off" DECIMAL(14,2) NOT NULL,
  "total" DECIMAL(14,2) NOT NULL,
  "narration" VARCHAR(1000),
  "journal_entry_id" UUID NOT NULL,
  "cancel_reason" VARCHAR(500),
  "cancelled_at" TIMESTAMPTZ(3),
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_bills_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "purchase_bills_number_key" ON "purchase_bills"("number");
CREATE UNIQUE INDEX "purchase_bills_journal_entry_id_key" ON "purchase_bills"("journal_entry_id");
CREATE INDEX "purchase_bills_supplier_id_bill_date_idx" ON "purchase_bills"("supplier_id", "bill_date");
CREATE INDEX "purchase_bills_bill_date_idx" ON "purchase_bills"("bill_date");
-- The same supplier invoice cannot be booked twice (a cancelled one may be booked again).
CREATE UNIQUE INDEX "purchase_bills_one_live_supplier_invoice" ON "purchase_bills" ("supplier_id", upper("supplier_invoice_no")) WHERE status = 'POSTED';
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "purchase_bill_lines" (
  "id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "kind" "purchase_line_kind" NOT NULL,
  "product_id" UUID,
  "account_id" UUID,
  "description" VARCHAR(300) NOT NULL,
  "hsn_code" VARCHAR(8) NOT NULL,
  "qty" DECIMAL(14,3) NOT NULL,
  "unit" VARCHAR(10) NOT NULL,
  "rate" DECIMAL(14,2) NOT NULL,
  "gst_rate" DECIMAL(5,2) NOT NULL,
  "itc_eligible" BOOLEAN NOT NULL,
  "taxable" DECIMAL(14,2) NOT NULL,
  "cgst" DECIMAL(14,2) NOT NULL,
  "sgst" DECIMAL(14,2) NOT NULL,
  "igst" DECIMAL(14,2) NOT NULL,
  CONSTRAINT "purchase_bill_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_bill_lines_target" CHECK ((kind = 'PRODUCT' AND product_id IS NOT NULL) OR (kind = 'ACCOUNT' AND account_id IS NOT NULL)),
  CONSTRAINT "purchase_bill_lines_qty" CHECK (qty > 0)
);
CREATE INDEX "purchase_bill_lines_bill_id_idx" ON "purchase_bill_lines"("bill_id");
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "purchase_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "purchase_returns" (
  "id" UUID NOT NULL,
  "number" SERIAL NOT NULL,
  "bill_id" UUID NOT NULL,
  "return_date" DATE NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "taxable" DECIMAL(14,2) NOT NULL,
  "cgst" DECIMAL(14,2) NOT NULL,
  "sgst" DECIMAL(14,2) NOT NULL,
  "igst" DECIMAL(14,2) NOT NULL,
  "round_off" DECIMAL(14,2) NOT NULL,
  "total" DECIMAL(14,2) NOT NULL,
  "journal_entry_id" UUID NOT NULL,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_returns_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "purchase_returns_number_key" ON "purchase_returns"("number");
CREATE UNIQUE INDEX "purchase_returns_journal_entry_id_key" ON "purchase_returns"("journal_entry_id");
CREATE INDEX "purchase_returns_bill_id_idx" ON "purchase_returns"("bill_id");
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "purchase_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "purchase_return_lines" (
  "id" UUID NOT NULL,
  "return_id" UUID NOT NULL,
  "bill_line_id" UUID NOT NULL,
  "qty" DECIMAL(14,3) NOT NULL,
  "taxable" DECIMAL(14,2) NOT NULL,
  "cgst" DECIMAL(14,2) NOT NULL,
  "sgst" DECIMAL(14,2) NOT NULL,
  "igst" DECIMAL(14,2) NOT NULL,
  CONSTRAINT "purchase_return_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_return_lines_qty" CHECK (qty > 0)
);
CREATE INDEX "purchase_return_lines_return_id_idx" ON "purchase_return_lines"("return_id");
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "purchase_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_bill_line_id_fkey" FOREIGN KEY ("bill_line_id") REFERENCES "purchase_bill_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Bills are never deleted or edited. Only the cancellation fields and the narration may change.
CREATE FUNCTION purchase_bill_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'purchase bills cannot be deleted'; END IF;
  IF NEW.supplier_id <> OLD.supplier_id OR NEW.supplier_invoice_no <> OLD.supplier_invoice_no OR NEW.bill_date <> OLD.bill_date
     OR NEW.total <> OLD.total OR NEW.taxable <> OLD.taxable OR NEW.cgst <> OLD.cgst OR NEW.sgst <> OLD.sgst OR NEW.igst <> OLD.igst THEN
    RAISE EXCEPTION 'a posted purchase bill cannot be edited; cancel it and enter it again';
  END IF;
  IF OLD.status = 'CANCELLED' THEN RAISE EXCEPTION 'a cancelled purchase bill cannot change'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bills_guard BEFORE UPDATE OR DELETE ON "purchase_bills" FOR EACH ROW EXECUTE FUNCTION purchase_bill_guard();
CREATE TRIGGER purchase_bill_lines_append_only BEFORE UPDATE OR DELETE ON "purchase_bill_lines" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER purchase_returns_append_only BEFORE UPDATE OR DELETE ON "purchase_returns" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER purchase_return_lines_append_only BEFORE UPDATE OR DELETE ON "purchase_return_lines" FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- New ledger accounts
INSERT INTO accounts (id, code, name, group_id, system_key, is_cash, is_bank)
SELECT gen_random_uuid(), v.code, v.name, g.id, v.sk, false, false FROM (VALUES
 ('1210','Raw material stock (closing, by journal)','1000','RAW_STOCK'),
 ('1300','Input CGST (credit receivable)','1000','CGST_IN'),
 ('1301','Input SGST (credit receivable)','1000','SGST_IN'),
 ('1302','Input IGST (credit receivable)','1000','IGST_IN'),
 ('2200','Suppliers (payable)','2000','PAYABLE'),
 ('5100','Raw material and other purchases','5000','PURCHASES'),
 ('5101','Purchase returns','5000','PURCHASE_RETURNS')
) AS v(code,name,grp,sk) JOIN account_groups g ON g.code = v.grp
ON CONFLICT DO NOTHING;

-- Permissions for existing installations
INSERT INTO "role_permissions" ("role_id", "module", "action")
  SELECT r.id, v.m, v.a FROM roles r JOIN (VALUES
    ('Purchase Manager','purchases','view'),('Purchase Manager','purchases','create'),('Purchase Manager','purchases','edit'),
    ('Accounts Manager','purchases','view'),('Accounts Manager','purchases','create'),('Accounts Manager','purchases','edit'),('Accounts Manager','purchases','approve'),
    ('Accountant','purchases','view'),('Accountant','purchases','create'),('Accountant','purchases','edit')
  ) AS v(rn,m,a) ON r.name = v.rn
  ON CONFLICT DO NOTHING;
