-- Owner settings, both off by default: invoice automatically at dispatch, and download the invoice PDF automatically.
ALTER TABLE organizations ADD COLUMN auto_invoice boolean NOT NULL DEFAULT false, ADD COLUMN auto_download_invoice boolean NOT NULL DEFAULT false;
