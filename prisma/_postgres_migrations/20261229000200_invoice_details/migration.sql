-- Company details printed on invoices, and transporter details on a dispatch.
ALTER TABLE organizations ADD COLUMN phone varchar(20), ADD COLUMN email varchar(200), ADD COLUMN bank_name varchar(100), ADD COLUMN bank_account varchar(30), ADD COLUMN bank_ifsc varchar(11), ADD COLUMN bank_branch varchar(100), ADD COLUMN invoice_terms varchar(1000);
ALTER TABLE dispatches ADD COLUMN transporter_name varchar(100), ADD COLUMN transporter_gstin char(15);
