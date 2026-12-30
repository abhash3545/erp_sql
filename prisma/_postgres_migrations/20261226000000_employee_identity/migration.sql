ALTER TABLE "employees" ADD COLUMN "aadhaar_number" CHAR(12), ADD COLUMN "pan_number" CHAR(10);
ALTER TABLE "employees" ADD CONSTRAINT "employees_aadhaar_format" CHECK (aadhaar_number IS NULL OR aadhaar_number ~ '^[2-9][0-9]{11}$');
ALTER TABLE "employees" ADD CONSTRAINT "employees_pan_format" CHECK (pan_number IS NULL OR pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$');

CREATE TABLE "employee_photos" (
  "employee_id" UUID NOT NULL,
  "content_type" VARCHAR(20) NOT NULL,
  "data" BYTEA NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "employee_photos_pkey" PRIMARY KEY ("employee_id"),
  CONSTRAINT "employee_photos_size" CHECK (octet_length(data) <= 65536)
);
ALTER TABLE "employee_photos" ADD CONSTRAINT "employee_photos_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
