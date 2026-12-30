-- Link goods received notes to the purchase bill that billed them, and store the company logo.
ALTER TABLE goods_receipts ADD COLUMN purchase_bill_id uuid REFERENCES purchase_bills(id);
CREATE INDEX goods_receipts_bill ON goods_receipts (purchase_bill_id);
ALTER TABLE organizations ADD COLUMN logo bytea, ADD COLUMN logo_type varchar(20);
