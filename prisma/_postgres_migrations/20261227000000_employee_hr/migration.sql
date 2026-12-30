-- Part 21: employee HR details, nominees and documents.
ALTER TABLE "employees"
  ADD COLUMN "date_of_birth" DATE,
  ADD COLUMN "gender" VARCHAR(10),
  ADD COLUMN "blood_group" VARCHAR(3),
  ADD COLUMN "uan" CHAR(12),
  ADD COLUMN "esi_number" VARCHAR(17),
  ADD COLUMN "current_address" VARCHAR(500),
  ADD COLUMN "permanent_address" VARCHAR(500),
  ADD COLUMN "emergency_name" VARCHAR(100),
  ADD COLUMN "emergency_relation" VARCHAR(50),
  ADD COLUMN "emergency_phone" VARCHAR(10),
  ADD COLUMN "bank_holder" VARCHAR(100),
  ADD COLUMN "bank_account" VARCHAR(30),
  ADD COLUMN "bank_ifsc" CHAR(11),
  ADD COLUMN "reporting_manager_id" UUID,
  ADD COLUMN "stage" VARCHAR(15) NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN "exit_date" DATE,
  ADD COLUMN "exit_reason" VARCHAR(300);

ALTER TABLE "employees"
  ADD CONSTRAINT "employees_gender_ck" CHECK (gender IS NULL OR gender IN ('MALE','FEMALE','OTHER')),
  ADD CONSTRAINT "employees_blood_ck" CHECK (blood_group IS NULL OR blood_group IN ('A+','A-','B+','B-','AB+','AB-','O+','O-')),
  ADD CONSTRAINT "employees_uan_ck" CHECK (uan IS NULL OR uan ~ '^[0-9]{12}$'),
  ADD CONSTRAINT "employees_esi_ck" CHECK (esi_number IS NULL OR esi_number ~ '^[0-9]{10,17}$'),
  ADD CONSTRAINT "employees_ifsc_ck" CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  ADD CONSTRAINT "employees_bank_acct_ck" CHECK (bank_account IS NULL OR bank_account ~ '^[A-Za-z0-9]{6,30}$'),
  ADD CONSTRAINT "employees_emergency_phone_ck" CHECK (emergency_phone IS NULL OR emergency_phone ~ '^[0-9]{10}$'),
  ADD CONSTRAINT "employees_stage_ck" CHECK (stage IN ('PROBATION','CONFIRMED','NOTICE_PERIOD')),
  ADD CONSTRAINT "employees_manager_not_self" CHECK (reporting_manager_id IS NULL OR reporting_manager_id <> id),
  ADD CONSTRAINT "employees_exit_after_join" CHECK (exit_date IS NULL OR joining_date IS NULL OR exit_date >= joining_date),
  ADD CONSTRAINT "employees_dob_before_join" CHECK (date_of_birth IS NULL OR joining_date IS NULL OR date_of_birth < joining_date);
ALTER TABLE "employees" ADD CONSTRAINT "employees_reporting_manager_fkey" FOREIGN KEY ("reporting_manager_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "employees_reporting_manager_idx" ON "employees"("reporting_manager_id");

CREATE TABLE "employee_nominees" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "employee_id" UUID NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "relationship" VARCHAR(50) NOT NULL,
  "date_of_birth" DATE,
  "purpose" VARCHAR(10) NOT NULL,
  "share_percent" DECIMAL(5,2) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "employee_nominees_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "employee_nominees_purpose_ck" CHECK (purpose IN ('PF','GRATUITY','BOTH')),
  CONSTRAINT "employee_nominees_share_ck" CHECK (share_percent > 0 AND share_percent <= 100)
);
ALTER TABLE "employee_nominees" ADD CONSTRAINT "employee_nominees_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "employee_nominees_employee_idx" ON "employee_nominees"("employee_id");

CREATE TABLE "employee_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "employee_id" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "title" VARCHAR(100) NOT NULL,
  "expiry_date" DATE,
  "content_type" VARCHAR(30) NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  "uploaded_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "employee_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "employee_documents_kind_ck" CHECK (kind IN ('AADHAAR','PAN','OFFER_LETTER','DRIVING_LICENCE','CANCELLED_CHEQUE','OTHER')),
  CONSTRAINT "employee_documents_size_ck" CHECK (octet_length(data) <= 1048576 AND size_bytes = octet_length(data))
);
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "employee_documents_employee_idx" ON "employee_documents"("employee_id");
CREATE INDEX "employee_documents_expiry_idx" ON "employee_documents"("expiry_date") WHERE expiry_date IS NOT NULL;
CREATE UNIQUE INDEX "employees_uan_uq" ON "employees"("organization_id", "uan") WHERE uan IS NOT NULL;
