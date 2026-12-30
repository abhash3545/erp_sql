CREATE TABLE `organizations` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `state_code` CHAR(2) NOT NULL,
  `gstin` CHAR(15) NULL,
  `address` VARCHAR(500) NOT NULL,
  `phone` VARCHAR(20) NULL,
  `email` VARCHAR(200) NULL,
  `bank_name` VARCHAR(100) NULL,
  `bank_account` VARCHAR(30) NULL,
  `bank_ifsc` VARCHAR(11) NULL,
  `bank_branch` VARCHAR(100) NULL,
  `invoice_terms` VARCHAR(1000) NULL,
  `auto_invoice` BOOLEAN NOT NULL DEFAULT 0,
  `auto_download_invoice` BOOLEAN NOT NULL DEFAULT 0,
  `logo` LONGBLOB NULL,
  `logo_type` VARCHAR(20) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_organizations_code` (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `locations` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `type` ENUM('CENTRAL_WAREHOUSE','GODOWN','OUTLET') NOT NULL,
  `state_code` CHAR(2) NOT NULL,
  `district` VARCHAR(100) NULL,
  `address` VARCHAR(500) NOT NULL,
  `gstin` CHAR(15) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_locations_organization_id_code` (`organization_id`,`code`),
  KEY `ix_locations_organization_id_type` (`organization_id`,`type`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employees` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `mobile` CHAR(10) NOT NULL,
  `email` VARCHAR(200) NULL,
  `department` VARCHAR(100) NULL,
  `designation` VARCHAR(100) NULL,
  `territory` VARCHAR(100) NULL,
  `joining_date` DATE NULL,
  `status` ENUM('ACTIVE','ON_LEAVE','LEFT') NOT NULL DEFAULT 'ACTIVE',
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  `location_id` CHAR(36) NULL,
  `aadhaar_number` CHAR(12) NULL,
  `pan_number` CHAR(10) NULL,
  `date_of_birth` DATE NULL,
  `gender` VARCHAR(10) NULL,
  `blood_group` VARCHAR(3) NULL,
  `uan` CHAR(12) NULL,
  `esi_number` VARCHAR(17) NULL,
  `current_address` VARCHAR(500) NULL,
  `permanent_address` VARCHAR(500) NULL,
  `emergency_name` VARCHAR(100) NULL,
  `emergency_relation` VARCHAR(50) NULL,
  `emergency_phone` VARCHAR(10) NULL,
  `bank_holder` VARCHAR(100) NULL,
  `bank_account` VARCHAR(30) NULL,
  `bank_ifsc` CHAR(11) NULL,
  `reporting_manager_id` CHAR(36) NULL,
  `stage` VARCHAR(15) NOT NULL DEFAULT 'CONFIRMED',
  `exit_date` DATE NULL,
  `exit_reason` VARCHAR(300) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_employees_mobile` (`mobile`),
  UNIQUE KEY `uq_employees_email` (`email`),
  UNIQUE KEY `uq_employees_organization_id_code` (`organization_id`,`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_nominees` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `relationship` VARCHAR(50) NOT NULL,
  `date_of_birth` DATE NULL,
  `purpose` VARCHAR(10) NOT NULL,
  `share_percent` DECIMAL(5, 2) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_employee_nominees_employee_id` (`employee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_documents` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `kind` VARCHAR(20) NOT NULL,
  `title` VARCHAR(100) NOT NULL,
  `expiry_date` DATE NULL,
  `content_type` VARCHAR(30) NOT NULL,
  `size_bytes` INT NOT NULL,
  `data` LONGBLOB NOT NULL,
  `uploaded_by` CHAR(36) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_employee_documents_employee_id` (`employee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `roles` (
  `id` CHAR(36) NOT NULL,
  `name` VARCHAR(50) NOT NULL,
  `is_super_admin` BOOLEAN NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_roles_name` (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `role_permissions` (
  `role_id` CHAR(36) NOT NULL,
  `module` VARCHAR(30) NOT NULL,
  `action` VARCHAR(10) NOT NULL,
  PRIMARY KEY (`role_id`,`module`,`action`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `users` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `role_id` CHAR(36) NOT NULL,
  `password_hash` VARCHAR(191) NOT NULL,
  `must_change_password` BOOLEAN NOT NULL DEFAULT 1,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `failed_attempts` INT NOT NULL DEFAULT 0,
  `locked_until` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_employee_id` (`employee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sessions` (
  `token_hash` CHAR(64) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expires_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`token_hash`),
  KEY `ix_sessions_user_id` (`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `audit_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `user_id` CHAR(36) NULL,
  `action` VARCHAR(50) NOT NULL,
  `entity` VARCHAR(50) NOT NULL,
  `entity_id` VARCHAR(64) NULL,
  `old_value` JSON NULL,
  `new_value` JSON NULL,
  `ip` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `ix_audit_logs_at` (`at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `grades` (
  `id` CHAR(36) NOT NULL,
  `name` VARCHAR(50) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_grades_name` (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `feed_types` (
  `id` CHAR(36) NOT NULL,
  `name` VARCHAR(50) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_feed_types_name` (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `products` (
  `id` CHAR(36) NOT NULL,
  `sku` VARCHAR(30) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `grade_id` CHAR(36) NOT NULL,
  `feed_type_id` CHAR(36) NOT NULL,
  `weight_per_bag_g` INT NOT NULL,
  `hsn_code` VARCHAR(8) NOT NULL,
  `gst_rate` DECIMAL(5, 2) NOT NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_products_sku` (`sku`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `customers` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `organization_id` CHAR(36) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `business_name` VARCHAR(200) NOT NULL,
  `contact_person` VARCHAR(200) NULL,
  `mobile` CHAR(10) NOT NULL,
  `email` VARCHAR(200) NULL,
  `address` VARCHAR(500) NOT NULL,
  `district` VARCHAR(100) NOT NULL,
  `state_code` CHAR(2) NOT NULL,
  `gstin` CHAR(15) NULL,
  `category` ENUM('DEALER','DISTRIBUTOR','FARMER','RETAILER') NOT NULL,
  `territory` VARCHAR(100) NULL,
  `assigned_executive_id` CHAR(36) NULL,
  `location_id` CHAR(36) NULL,
  `credit_limit` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `credit_days` INT NOT NULL DEFAULT 0,
  `notes` VARCHAR(2000) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_customers_number` (`number`),
  KEY `ix_customers_organization_id_assigned_executive_id` (`organization_id`,`assigned_executive_id`),
  KEY `ix_customers_mobile` (`mobile`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `price_rules` (
  `id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `category` ENUM('DEALER','DISTRIBUTOR','FARMER','RETAILER') NULL,
  `customer_id` CHAR(36) NULL,
  `location_id` CHAR(36) NULL,
  `rate` DECIMAL(12, 2) NOT NULL,
  `effective_from` DATE NOT NULL,
  `reason` VARCHAR(500) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_price_rules_product_id_effective_from` (`product_id`,`effective_from`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_balances` (
  `location_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `bags` INT NOT NULL,
  PRIMARY KEY (`location_id`,`product_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_movements` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `posting_date` DATE NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `type` ENUM('OPENING','RECEIPT','TRANSFER_OUT','TRANSFER_IN','DISPATCH','SALES_RETURN','DAMAGE','EXPIRY','COUNT_ADJUSTMENT','PURCHASE','PURCHASE_RETURN') NOT NULL,
  `bags` INT NOT NULL,
  `unit_cost` DECIMAL(12, 2) NULL,
  `ref_type` VARCHAR(30) NOT NULL,
  `ref_id` VARCHAR(64) NOT NULL,
  `note` VARCHAR(500) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_stock_movements_location_id_product_id_posting_date` (`location_id`,`product_id`,`posting_date`),
  KEY `ix_stock_movements_ref_type_ref_id` (`ref_type`,`ref_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_documents` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `type` ENUM('OPENING','RECEIPT','DAMAGE','EXPIRY','COUNT') NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `doc_date` DATE NOT NULL,
  `bags` INT NOT NULL,
  `book_bags` INT NULL,
  `unit_cost` DECIMAL(12, 2) NULL,
  `reference` VARCHAR(100) NULL,
  `note` VARCHAR(500) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stock_documents_number` (`number`),
  KEY `ix_stock_documents_location_id_doc_date` (`location_id`,`doc_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_transfers` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `from_location_id` CHAR(36) NOT NULL,
  `to_location_id` CHAR(36) NOT NULL,
  `status` ENUM('SUBMITTED','IN_TRANSIT','RECEIVED','REJECTED') NOT NULL DEFAULT 'SUBMITTED',
  `note` VARCHAR(500) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `decided_by_id` CHAR(36) NULL,
  `decided_at` DATETIME(3) NULL,
  `decision_note` VARCHAR(500) NULL,
  `received_by_id` CHAR(36) NULL,
  `received_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stock_transfers_number` (`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_transfer_lines` (
  `id` CHAR(36) NOT NULL,
  `transfer_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `bags_sent` INT NOT NULL,
  `bags_received` INT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stock_transfer_lines_transfer_id_product_id` (`transfer_id`,`product_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `financial_years` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `label` VARCHAR(20) NOT NULL,
  `start_date` DATE NOT NULL,
  `end_date` DATE NOT NULL,
  `is_closed` BOOLEAN NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_financial_years_organization_id_label` (`organization_id`,`label`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `account_groups` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(10) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `type` ENUM('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_account_groups_code` (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `accounts` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(10) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `group_id` CHAR(36) NOT NULL,
  `system_key` VARCHAR(30) NULL,
  `is_cash` BOOLEAN NOT NULL DEFAULT 0,
  `is_bank` BOOLEAN NOT NULL DEFAULT 0,
  `location_id` CHAR(36) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_accounts_code` (`code`),
  UNIQUE KEY `uq_accounts_system_key` (`system_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `number_series` (
  `type` VARCHAR(30) NOT NULL,
  `financial_year_id` CHAR(36) NOT NULL,
  `last` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`type`,`financial_year_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `journal_entries` (
  `id` CHAR(36) NOT NULL,
  `number` VARCHAR(40) NOT NULL,
  `type` ENUM('JOURNAL','PAYMENT','RECEIPT','CONTRA','EXPENSE','OPENING','SALES_INVOICE','CREDIT_NOTE','DEBIT_NOTE','REVERSAL','PURCHASE_BILL','CLOSING') NOT NULL,
  `entry_date` DATE NOT NULL,
  `financial_year_id` CHAR(36) NOT NULL,
  `narration` VARCHAR(500) NOT NULL,
  `location_id` CHAR(36) NULL,
  `ref_type` VARCHAR(30) NULL,
  `ref_id` CHAR(36) NULL,
  `reversal_of_id` CHAR(36) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_journal_entries_number` (`number`),
  UNIQUE KEY `uq_journal_entries_reversal_of_id` (`reversal_of_id`),
  KEY `ix_journal_entries_entry_date` (`entry_date`),
  KEY `ix_journal_entries_ref_type_ref_id` (`ref_type`,`ref_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `journal_lines` (
  `id` CHAR(36) NOT NULL,
  `entry_id` CHAR(36) NOT NULL,
  `account_id` CHAR(36) NOT NULL,
  `customer_id` CHAR(36) NULL,
  `supplier_id` CHAR(36) NULL,
  `debit` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `credit` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `due_date` DATE NULL,
  `memo` VARCHAR(200) NULL,
  PRIMARY KEY (`id`),
  KEY `ix_journal_lines_account_id` (`account_id`),
  KEY `ix_journal_lines_customer_id` (`customer_id`),
  KEY `ix_journal_lines_supplier_id` (`supplier_id`),
  KEY `ix_journal_lines_entry_id` (`entry_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `orders` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `customer_id` CHAR(36) NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `status` ENUM('DRAFT','SUBMITTED','UNDER_REVIEW','RETURNED','APPROVED','REJECTED','ASSIGNED','PARTIALLY_DISPATCHED','DISPATCHED','INVOICED','COMPLETED','CANCELLED') NOT NULL DEFAULT 'DRAFT',
  `order_date` DATE NOT NULL,
  `delivery_date` DATE NULL,
  `notes` VARCHAR(1000) NULL,
  `buyer_order_no` VARCHAR(40) NULL,
  `credit_override` BOOLEAN NOT NULL DEFAULT 0,
  `override_reason` VARCHAR(500) NULL,
  `decision_reason` VARCHAR(500) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `approved_by_id` CHAR(36) NULL,
  `approved_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_orders_number` (`number`),
  KEY `ix_orders_customer_id` (`customer_id`),
  KEY `ix_orders_status` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `order_lines` (
  `id` CHAR(36) NOT NULL,
  `order_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `bags` INT NOT NULL,
  `list_rate` DECIMAL(12, 2) NOT NULL,
  `approved_rate` DECIMAL(12, 2) NULL,
  `dispatched_bags` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `order_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `order_id` CHAR(36) NOT NULL,
  `action` VARCHAR(30) NOT NULL,
  `from_status` ENUM('DRAFT','SUBMITTED','UNDER_REVIEW','RETURNED','APPROVED','REJECTED','ASSIGNED','PARTIALLY_DISPATCHED','DISPATCHED','INVOICED','COMPLETED','CANCELLED') NULL,
  `to_status` ENUM('DRAFT','SUBMITTED','UNDER_REVIEW','RETURNED','APPROVED','REJECTED','ASSIGNED','PARTIALLY_DISPATCHED','DISPATCHED','INVOICED','COMPLETED','CANCELLED') NULL,
  `note` VARCHAR(1000) NULL,
  `user_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_order_events_order_id` (`order_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `dispatches` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `order_id` CHAR(36) NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `vehicle_no` VARCHAR(20) NOT NULL,
  `driver_name` VARCHAR(100) NOT NULL,
  `driver_mobile` CHAR(10) NULL,
  `dispatch_date` DATE NOT NULL,
  `lr_no` VARCHAR(40) NULL,
  `status` ENUM('DISPATCHED','DELIVERED','SHORT_DELIVERED') NOT NULL DEFAULT 'DISPATCHED',
  `delivered_at` DATE NULL,
  `note` VARCHAR(500) NULL,
  `transport_cost` DECIMAL(12, 2) NULL,
  `eway_bill_no` VARCHAR(20) NULL,
  `transporter_name` VARCHAR(100) NULL,
  `transporter_gstin` CHAR(15) NULL,
  `delivered_to` VARCHAR(100) NULL,
  `pod_note` VARCHAR(300) NULL,
  `vehicle_id` CHAR(36) NULL,
  `driver_id` CHAR(36) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_dispatches_number` (`number`),
  KEY `ix_dispatches_order_id` (`order_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `dispatch_lines` (
  `id` CHAR(36) NOT NULL,
  `dispatch_id` CHAR(36) NOT NULL,
  `order_line_id` CHAR(36) NOT NULL,
  `bags` INT NOT NULL,
  `delivered_bags` INT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `invoices` (
  `id` CHAR(36) NOT NULL,
  `irn` VARCHAR(64) NULL,
  `irn_date` DATE NULL,
  `ack_no` VARCHAR(30) NULL,
  `number` VARCHAR(40) NOT NULL,
  `doc_type` VARCHAR(20) NOT NULL,
  `order_id` CHAR(36) NOT NULL,
  `dispatch_id` CHAR(36) NOT NULL,
  `customer_id` CHAR(36) NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `invoice_date` DATE NOT NULL,
  `due_date` DATE NOT NULL,
  `supplier_state_code` CHAR(2) NOT NULL,
  `supplier_gstin` CHAR(15) NULL,
  `place_of_supply` CHAR(2) NOT NULL,
  `customer_gstin` CHAR(15) NULL,
  `customer_name` VARCHAR(200) NOT NULL,
  `customer_address` VARCHAR(500) NOT NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  `round_off` DECIMAL(6, 2) NOT NULL,
  `total` DECIMAL(14, 2) NOT NULL,
  `status` ENUM('ISSUED','CANCELLED') NOT NULL DEFAULT 'ISSUED',
  `cancel_reason` VARCHAR(500) NULL,
  `cancelled_at` DATETIME(3) NULL,
  `narration` VARCHAR(1000) NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_invoices_number` (`number`),
  KEY `ix_invoices_customer_id` (`customer_id`),
  KEY `ix_invoices_invoice_date` (`invoice_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `invoice_lines` (
  `id` CHAR(36) NOT NULL,
  `invoice_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `description` VARCHAR(200) NOT NULL,
  `hsn_code` VARCHAR(8) NOT NULL,
  `bags` INT NOT NULL,
  `rate` DECIMAL(12, 2) NOT NULL,
  `gst_rate` DECIMAL(5, 2) NOT NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `credit_notes` (
  `id` CHAR(36) NOT NULL,
  `number` VARCHAR(40) NOT NULL,
  `invoice_id` CHAR(36) NOT NULL,
  `note_date` DATE NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `restock` BOOLEAN NOT NULL,
  `restock_location_id` CHAR(36) NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  `round_off` DECIMAL(6, 2) NOT NULL,
  `total` DECIMAL(14, 2) NOT NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_credit_notes_number` (`number`),
  KEY `ix_credit_notes_invoice_id` (`invoice_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `credit_note_lines` (
  `id` CHAR(36) NOT NULL,
  `credit_note_id` CHAR(36) NOT NULL,
  `invoice_line_id` CHAR(36) NOT NULL,
  `bags` INT NOT NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `visits` (
  `id` CHAR(36) NOT NULL,
  `customer_id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `visit_date` DATE NOT NULL,
  `purpose` VARCHAR(200) NOT NULL,
  `notes` VARCHAR(1000) NULL,
  `outcome` VARCHAR(300) NULL,
  `next_follow_up` DATE NULL,
  `follow_up_done` BOOLEAN NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_visits_employee_id_visit_date` (`employee_id`,`visit_date`),
  KEY `ix_visits_next_follow_up` (`next_follow_up`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_targets` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `month` DATE NOT NULL,
  `bags` INT NOT NULL,
  `collections` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sales_targets_employee_id_month` (`employee_id`,`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `suppliers` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `organization_id` CHAR(36) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `contact_person` VARCHAR(200) NULL,
  `mobile` VARCHAR(15) NULL,
  `email` VARCHAR(200) NULL,
  `address` VARCHAR(500) NOT NULL,
  `state_code` CHAR(2) NOT NULL,
  `gstin` CHAR(15) NULL,
  `pan` CHAR(10) NULL,
  `payment_days` INT NOT NULL DEFAULT 0,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_suppliers_number` (`number`),
  KEY `ix_suppliers_organization_id` (`organization_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `purchase_bills` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `supplier_id` CHAR(36) NOT NULL,
  `supplier_name` VARCHAR(200) NOT NULL,
  `supplier_gstin` CHAR(15) NULL,
  `supplier_state_code` CHAR(2) NOT NULL,
  `supplier_invoice_no` VARCHAR(50) NOT NULL,
  `supplier_invoice_date` DATE NOT NULL,
  `bill_date` DATE NOT NULL,
  `due_date` DATE NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `place_of_supply` CHAR(2) NOT NULL,
  `status` ENUM('POSTED','CANCELLED') NOT NULL DEFAULT 'POSTED',
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  `round_off` DECIMAL(14, 2) NOT NULL,
  `total` DECIMAL(14, 2) NOT NULL,
  `narration` VARCHAR(1000) NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `cancel_reason` VARCHAR(500) NULL,
  `cancelled_at` DATETIME(3) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_purchase_bills_number` (`number`),
  UNIQUE KEY `uq_purchase_bills_journal_entry_id` (`journal_entry_id`),
  KEY `ix_purchase_bills_supplier_id_bill_date` (`supplier_id`,`bill_date`),
  KEY `ix_purchase_bills_bill_date` (`bill_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `purchase_bill_lines` (
  `id` CHAR(36) NOT NULL,
  `bill_id` CHAR(36) NOT NULL,
  `kind` ENUM('PRODUCT','ACCOUNT') NOT NULL,
  `product_id` CHAR(36) NULL,
  `account_id` CHAR(36) NULL,
  `description` VARCHAR(300) NOT NULL,
  `hsn_code` VARCHAR(8) NOT NULL,
  `qty` DECIMAL(14, 3) NOT NULL,
  `unit` VARCHAR(10) NOT NULL,
  `rate` DECIMAL(14, 2) NOT NULL,
  `gst_rate` DECIMAL(5, 2) NOT NULL,
  `itc_eligible` BOOLEAN NOT NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_purchase_bill_lines_bill_id` (`bill_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `purchase_returns` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `bill_id` CHAR(36) NOT NULL,
  `return_date` DATE NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  `round_off` DECIMAL(14, 2) NOT NULL,
  `total` DECIMAL(14, 2) NOT NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_purchase_returns_number` (`number`),
  UNIQUE KEY `uq_purchase_returns_journal_entry_id` (`journal_entry_id`),
  KEY `ix_purchase_returns_bill_id` (`bill_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `purchase_return_lines` (
  `id` CHAR(36) NOT NULL,
  `return_id` CHAR(36) NOT NULL,
  `bill_line_id` CHAR(36) NOT NULL,
  `qty` DECIMAL(14, 3) NOT NULL,
  `taxable` DECIMAL(14, 2) NOT NULL,
  `cgst` DECIMAL(14, 2) NOT NULL,
  `sgst` DECIMAL(14, 2) NOT NULL,
  `igst` DECIMAL(14, 2) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_purchase_return_lines_return_id` (`return_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `payroll_settings` (
  `organization_id` CHAR(36) NOT NULL,
  `pf_employee_rate` DECIMAL(5, 2) NOT NULL DEFAULT 12,
  `pf_employer_rate` DECIMAL(5, 2) NOT NULL DEFAULT 12,
  `pf_wage_ceiling` DECIMAL(12, 2) NOT NULL DEFAULT 15000,
  `esi_employee_rate` DECIMAL(5, 2) NOT NULL DEFAULT 0.75,
  `esi_employer_rate` DECIMAL(5, 2) NOT NULL DEFAULT 3.25,
  `esi_gross_limit` DECIMAL(12, 2) NOT NULL DEFAULT 21000,
  `weekly_off` SMALLINT NOT NULL DEFAULT 0,
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`organization_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `salary_structures` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `effective_from` DATE NOT NULL,
  `basic` DECIMAL(12, 2) NOT NULL,
  `hra` DECIMAL(12, 2) NOT NULL,
  `other_allowance` DECIMAL(12, 2) NOT NULL,
  `pf_applicable` BOOLEAN NOT NULL,
  `esi_applicable` BOOLEAN NOT NULL,
  `professional_tax` DECIMAL(10, 2) NOT NULL,
  `tds_monthly` DECIMAL(10, 2) NOT NULL,
  `uan` VARCHAR(20) NULL,
  `esi_number` VARCHAR(20) NULL,
  `pan` VARCHAR(10) NULL,
  `bank_account` VARCHAR(30) NULL,
  `ifsc` VARCHAR(11) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_salary_structures_employee_id_effective_from` (`employee_id`,`effective_from`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `payroll_runs` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `organization_id` CHAR(36) NOT NULL,
  `month` CHAR(7) NOT NULL,
  `status` ENUM('DRAFT','POSTED','CANCELLED') NOT NULL DEFAULT 'DRAFT',
  `journal_entry_id` CHAR(36) NULL,
  `payment_entry_id` CHAR(36) NULL,
  `paid_at` DATE NULL,
  `cancel_reason` VARCHAR(500) NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `posted_by_id` CHAR(36) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `posted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payroll_runs_number` (`number`),
  UNIQUE KEY `uq_payroll_runs_journal_entry_id` (`journal_entry_id`),
  UNIQUE KEY `uq_payroll_runs_payment_entry_id` (`payment_entry_id`),
  KEY `ix_payroll_runs_organization_id_month` (`organization_id`,`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `payroll_lines` (
  `id` CHAR(36) NOT NULL,
  `run_id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `employee_code` VARCHAR(20) NOT NULL,
  `employee_name` VARCHAR(200) NOT NULL,
  `structure_id` CHAR(36) NOT NULL,
  `days_in_month` INT NOT NULL,
  `days_paid` DECIMAL(4, 1) NOT NULL,
  `basic` DECIMAL(12, 2) NOT NULL,
  `hra` DECIMAL(12, 2) NOT NULL,
  `other_allowance` DECIMAL(12, 2) NOT NULL,
  `extra_earnings` DECIMAL(12, 2) NOT NULL,
  `gross` DECIMAL(12, 2) NOT NULL,
  `pf_employee` DECIMAL(12, 2) NOT NULL,
  `pf_employer` DECIMAL(12, 2) NOT NULL,
  `esi_employee` DECIMAL(12, 2) NOT NULL,
  `esi_employer` DECIMAL(12, 2) NOT NULL,
  `professional_tax` DECIMAL(12, 2) NOT NULL,
  `tds` DECIMAL(12, 2) NOT NULL,
  `advance_recovery` DECIMAL(12, 2) NOT NULL,
  `net` DECIMAL(12, 2) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payroll_lines_run_id_employee_id` (`run_id`,`employee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_advances` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `advance_date` DATE NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  `monthly_recovery` DECIMAL(12, 2) NOT NULL,
  `note` VARCHAR(300) NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `created_by_id` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_employee_advances_journal_entry_id` (`journal_entry_id`),
  KEY `ix_employee_advances_employee_id` (`employee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_photos` (
  `employee_id` CHAR(36) NOT NULL,
  `content_type` VARCHAR(20) NOT NULL,
  `data` LONGBLOB NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`employee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `leave_types` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `code` VARCHAR(10) NOT NULL,
  `name` VARCHAR(60) NOT NULL,
  `days_per_year` DECIMAL(5, 1) NOT NULL,
  `is_paid` BOOLEAN NOT NULL DEFAULT 1,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_leave_types_organization_id_code` (`organization_id`,`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `leave_requests` (
  `id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `leave_type_id` CHAR(36) NOT NULL,
  `from_date` DATE NOT NULL,
  `to_date` DATE NOT NULL,
  `days` DECIMAL(4, 1) NOT NULL,
  `half_day` BOOLEAN NOT NULL DEFAULT 0,
  `reason` VARCHAR(300) NOT NULL,
  `status` VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  `decided_by` CHAR(36) NULL,
  `decided_at` DATETIME(3) NULL,
  `decision_note` VARCHAR(300) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_leave_requests_employee_id_from_date` (`employee_id`,`from_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `attendance` (
  `employee_id` CHAR(36) NOT NULL,
  `work_date` DATE NOT NULL,
  `status` VARCHAR(3) NOT NULL,
  `note` VARCHAR(200) NULL,
  `marked_by` CHAR(36) NULL,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`employee_id`,`work_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `holidays` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `holiday_date` DATE NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_holidays_organization_id_holiday_date` (`organization_id`,`holiday_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `reorder_levels` (
  `location_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `level_bags` INT NOT NULL,
  PRIMARY KEY (`location_id`,`product_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_counts` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `location_id` CHAR(36) NOT NULL,
  `count_date` DATE NOT NULL,
  `status` VARCHAR(8) NOT NULL DEFAULT 'DRAFT',
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `posted_by` CHAR(36) NULL,
  `posted_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stock_counts_number` (`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_count_lines` (
  `id` CHAR(36) NOT NULL,
  `count_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `book_bags` INT NOT NULL DEFAULT 0,
  `counted_bags` INT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stock_count_lines_count_id_product_id` (`count_id`,`product_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `vehicles` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `number` VARCHAR(20) NOT NULL,
  `kind` VARCHAR(40) NULL,
  `capacity_kg` INT NULL,
  `owner_name` VARCHAR(100) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_vehicles_organization_id_number` (`organization_id`,`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `drivers` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `mobile` CHAR(10) NULL,
  `licence_no` VARCHAR(30) NULL,
  `licence_expiry` DATE NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `dispatch_pod` (
  `dispatch_id` CHAR(36) NOT NULL,
  `content_type` VARCHAR(30) NOT NULL,
  `data` LONGBLOB NOT NULL,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`dispatch_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `customer_addresses` (
  `id` CHAR(36) NOT NULL,
  `customer_id` CHAR(36) NOT NULL,
  `label` VARCHAR(60) NOT NULL,
  `address` VARCHAR(500) NOT NULL,
  `district` VARCHAR(100) NULL,
  `state_code` CHAR(2) NOT NULL,
  `contact_name` VARCHAR(100) NULL,
  `mobile` CHAR(10) NULL,
  `is_default` BOOLEAN NOT NULL DEFAULT 0,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `tasks` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `customer_id` CHAR(36) NULL,
  `assigned_to` CHAR(36) NOT NULL,
  `title` VARCHAR(200) NOT NULL,
  `notes` VARCHAR(1000) NULL,
  `due_date` DATE NOT NULL,
  `status` VARCHAR(5) NOT NULL DEFAULT 'OPEN',
  `done_at` DATETIME(3) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_tasks_assigned_to_status_due_date` (`assigned_to`,`status`,`due_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rebate_schemes` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `from_date` DATE NOT NULL,
  `to_date` DATE NOT NULL,
  `basis` VARCHAR(6) NOT NULL,
  `mode` VARCHAR(8) NOT NULL,
  `applies` VARCHAR(5) NOT NULL,
  `category` VARCHAR(20) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rebate_slabs` (
  `id` CHAR(36) NOT NULL,
  `scheme_id` CHAR(36) NOT NULL,
  `threshold` DECIMAL(14, 2) NOT NULL,
  `value` DECIMAL(10, 2) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rebate_slabs_scheme_id_threshold` (`scheme_id`,`threshold`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rebate_settlements` (
  `id` CHAR(36) NOT NULL,
  `scheme_id` CHAR(36) NOT NULL,
  `customer_id` CHAR(36) NOT NULL,
  `bags` INT NOT NULL,
  `sales` DECIMAL(14, 2) NOT NULL,
  `rebate` DECIMAL(14, 2) NOT NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rebate_settlements_scheme_id_customer_id` (`scheme_id`,`customer_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `bank_statement_lines` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `account_id` CHAR(36) NOT NULL,
  `txn_date` DATE NOT NULL,
  `description` VARCHAR(300) NOT NULL,
  `money_out` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `money_in` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `fingerprint` VARCHAR(64) NOT NULL,
  `matched_line_id` CHAR(36) NULL,
  `matched_at` DATETIME(3) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_bank_statement_lines_matched_line_id` (`matched_line_id`),
  UNIQUE KEY `uq_bank_statement_lines_account_id_fingerprint` (`account_id`,`fingerprint`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `cheques` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `direction` VARCHAR(8) NOT NULL,
  `cheque_no` VARCHAR(20) NOT NULL,
  `bank_name` VARCHAR(100) NULL,
  `cheque_date` DATE NOT NULL,
  `amount` DECIMAL(14, 2) NOT NULL,
  `customer_id` CHAR(36) NULL,
  `supplier_id` CHAR(36) NULL,
  `status` VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  `journal_entry_id` CHAR(36) NULL,
  `bounce_charge` DECIMAL(10, 2) NULL,
  `decided_on` DATE NULL,
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_cheques_organization_id_status_cheque_date` (`organization_id`,`status`,`cheque_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `expense_claims` (
  `id` CHAR(36) NOT NULL,
  `number` INT NOT NULL AUTO_INCREMENT,
  `organization_id` CHAR(36) NOT NULL,
  `employee_id` CHAR(36) NOT NULL,
  `claim_date` DATE NOT NULL,
  `account_id` CHAR(36) NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  `description` VARCHAR(300) NOT NULL,
  `status` VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  `decided_by` CHAR(36) NULL,
  `decided_at` DATETIME(3) NULL,
  `decision_note` VARCHAR(300) NULL,
  `approval_entry_id` CHAR(36) NULL,
  `paid_entry_id` CHAR(36) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_expense_claims_number` (`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fixed_assets` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `purchase_date` DATE NOT NULL,
  `cost` DECIMAL(14, 2) NOT NULL,
  `residual_value` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `method` VARCHAR(3) NOT NULL,
  `life_years` DECIMAL(4, 1) NULL,
  `wdv_rate` DECIMAL(5, 2) NULL,
  `asset_account_id` CHAR(36) NOT NULL,
  `status` VARCHAR(8) NOT NULL DEFAULT 'ACTIVE',
  `disposed_on` DATE NULL,
  `note` VARCHAR(300) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fixed_assets_organization_id_code` (`organization_id`,`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `depreciation_entries` (
  `id` CHAR(36) NOT NULL,
  `asset_id` CHAR(36) NOT NULL,
  `month` DATE NOT NULL,
  `amount` DECIMAL(14, 2) NOT NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_depreciation_entries_asset_id_month` (`asset_id`,`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `tds_entries` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `supplier_id` CHAR(36) NOT NULL,
  `section` VARCHAR(10) NOT NULL,
  `deduction_date` DATE NOT NULL,
  `base_amount` DECIMAL(14, 2) NOT NULL,
  `rate` DECIMAL(5, 2) NOT NULL,
  `amount` DECIMAL(14, 2) NOT NULL,
  `journal_entry_id` CHAR(36) NOT NULL,
  `deposit_entry_id` CHAR(36) NULL,
  `challan_no` VARCHAR(30) NULL,
  `deposited_on` DATE NULL,
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `outlet_closings` (
  `id` CHAR(36) NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `closing_date` DATE NOT NULL,
  `opening_cash` DECIMAL(14, 2) NOT NULL,
  `cash_in` DECIMAL(14, 2) NOT NULL,
  `cash_out` DECIMAL(14, 2) NOT NULL,
  `expected_cash` DECIMAL(14, 2) NOT NULL,
  `counted_cash` DECIMAL(14, 2) NOT NULL,
  `difference` DECIMAL(14, 2) NOT NULL,
  `sales_total` DECIMAL(14, 2) NOT NULL DEFAULT 0,
  `note` VARCHAR(300) NULL,
  `closed_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_outlet_closings_location_id_closing_date` (`location_id`,`closing_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `product_costs` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `product_id` CHAR(36) NOT NULL,
  `cost_per_bag` DECIMAL(12, 2) NOT NULL,
  `effective_from` DATE NOT NULL,
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_costs_product_id_effective_from` (`product_id`,`effective_from`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `incentive_rules` (
  `organization_id` CHAR(36) NOT NULL,
  `per_bag` DECIMAL(10, 2) NOT NULL DEFAULT 0,
  `collection_pct` DECIMAL(6, 3) NOT NULL DEFAULT 0,
  `min_achievement_pct` DECIMAL(6, 2) NOT NULL DEFAULT 0,
  `updated_by` CHAR(36) NULL,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`organization_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `raw_materials` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `reorder_kg` DECIMAL(14, 3) NOT NULL DEFAULT 0,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_raw_materials_organization_id_code` (`organization_id`,`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `purchase_orders` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `number` VARCHAR(20) NOT NULL,
  `supplier_id` CHAR(36) NOT NULL,
  `order_date` DATE NOT NULL,
  `expected_date` DATE NULL,
  `status` VARCHAR(12) NOT NULL DEFAULT 'OPEN',
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_purchase_orders_number` (`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `purchase_order_lines` (
  `id` CHAR(36) NOT NULL,
  `purchase_order_id` CHAR(36) NOT NULL,
  `material_id` CHAR(36) NOT NULL,
  `qty_kg` DECIMAL(14, 3) NOT NULL,
  `rate_per_kg` DECIMAL(12, 3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_purchase_order_lines_purchase_order_id_material_id` (`purchase_order_id`,`material_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `goods_receipts` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `number` VARCHAR(20) NOT NULL,
  `purchase_order_id` CHAR(36) NULL,
  `supplier_id` CHAR(36) NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `receipt_date` DATE NOT NULL,
  `vehicle_no` VARCHAR(20) NULL,
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `purchase_bill_id` CHAR(36) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_goods_receipts_number` (`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `goods_receipt_lines` (
  `id` CHAR(36) NOT NULL,
  `goods_receipt_id` CHAR(36) NOT NULL,
  `material_id` CHAR(36) NOT NULL,
  `received_kg` DECIMAL(14, 3) NOT NULL,
  `deduction_kg` DECIMAL(14, 3) NOT NULL DEFAULT 0,
  `net_kg` DECIMAL(14, 3) NOT NULL,
  `rate_per_kg` DECIMAL(12, 3) NOT NULL,
  `moisture_pct` DECIMAL(5, 2) NULL,
  `note` VARCHAR(200) NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `raw_material_movements` (
  `id` CHAR(36) NOT NULL,
  `organization_id` CHAR(36) NOT NULL,
  `material_id` CHAR(36) NOT NULL,
  `location_id` CHAR(36) NOT NULL,
  `kind` VARCHAR(12) NOT NULL,
  `qty_kg` DECIMAL(14, 3) NOT NULL,
  `rate_per_kg` DECIMAL(12, 3) NULL,
  `movement_date` DATE NOT NULL,
  `ref_type` VARCHAR(20) NULL,
  `ref_id` CHAR(36) NULL,
  `note` VARCHAR(300) NULL,
  `created_by` CHAR(36) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_raw_material_movements_material_id_location_id_movement_date` (`material_id`,`location_id`,`movement_date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `locations` ADD CONSTRAINT `fk_locations_organization_id` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employees` ADD CONSTRAINT `fk_employees_organization_id` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employees` ADD CONSTRAINT `fk_employees_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employees` ADD CONSTRAINT `fk_employees_reporting_manager_id` FOREIGN KEY (`reporting_manager_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employee_nominees` ADD CONSTRAINT `fk_employee_nominees_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `employee_documents` ADD CONSTRAINT `fk_employee_documents_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `role_permissions` ADD CONSTRAINT `fk_role_permissions_role_id` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `users` ADD CONSTRAINT `fk_users_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `users` ADD CONSTRAINT `fk_users_role_id` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `sessions` ADD CONSTRAINT `fk_sessions_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `audit_logs` ADD CONSTRAINT `fk_audit_logs_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `products` ADD CONSTRAINT `fk_products_grade_id` FOREIGN KEY (`grade_id`) REFERENCES `grades` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `products` ADD CONSTRAINT `fk_products_feed_type_id` FOREIGN KEY (`feed_type_id`) REFERENCES `feed_types` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `customers` ADD CONSTRAINT `fk_customers_organization_id` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `customers` ADD CONSTRAINT `fk_customers_assigned_executive_id` FOREIGN KEY (`assigned_executive_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `customers` ADD CONSTRAINT `fk_customers_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `price_rules` ADD CONSTRAINT `fk_price_rules_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `price_rules` ADD CONSTRAINT `fk_price_rules_customer_id` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `price_rules` ADD CONSTRAINT `fk_price_rules_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `price_rules` ADD CONSTRAINT `fk_price_rules_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_balances` ADD CONSTRAINT `fk_stock_balances_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_balances` ADD CONSTRAINT `fk_stock_balances_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_movements` ADD CONSTRAINT `fk_stock_movements_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_movements` ADD CONSTRAINT `fk_stock_movements_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_movements` ADD CONSTRAINT `fk_stock_movements_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_documents` ADD CONSTRAINT `fk_stock_documents_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_documents` ADD CONSTRAINT `fk_stock_documents_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_documents` ADD CONSTRAINT `fk_stock_documents_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_transfers` ADD CONSTRAINT `fk_stock_transfers_from_location_id` FOREIGN KEY (`from_location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_transfers` ADD CONSTRAINT `fk_stock_transfers_to_location_id` FOREIGN KEY (`to_location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_transfers` ADD CONSTRAINT `fk_stock_transfers_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_transfers` ADD CONSTRAINT `fk_stock_transfers_decided_by_id` FOREIGN KEY (`decided_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_transfers` ADD CONSTRAINT `fk_stock_transfers_received_by_id` FOREIGN KEY (`received_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_transfer_lines` ADD CONSTRAINT `fk_stock_transfer_lines_transfer_id` FOREIGN KEY (`transfer_id`) REFERENCES `stock_transfers` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `stock_transfer_lines` ADD CONSTRAINT `fk_stock_transfer_lines_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `accounts` ADD CONSTRAINT `fk_accounts_group_id` FOREIGN KEY (`group_id`) REFERENCES `account_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `accounts` ADD CONSTRAINT `fk_accounts_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_entries` ADD CONSTRAINT `fk_journal_entries_financial_year_id` FOREIGN KEY (`financial_year_id`) REFERENCES `financial_years` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_entries` ADD CONSTRAINT `fk_journal_entries_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_entries` ADD CONSTRAINT `fk_journal_entries_reversal_of_id` FOREIGN KEY (`reversal_of_id`) REFERENCES `journal_entries` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_entries` ADD CONSTRAINT `fk_journal_entries_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_lines` ADD CONSTRAINT `fk_journal_lines_entry_id` FOREIGN KEY (`entry_id`) REFERENCES `journal_entries` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_lines` ADD CONSTRAINT `fk_journal_lines_account_id` FOREIGN KEY (`account_id`) REFERENCES `accounts` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_lines` ADD CONSTRAINT `fk_journal_lines_customer_id` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `journal_lines` ADD CONSTRAINT `fk_journal_lines_supplier_id` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `orders` ADD CONSTRAINT `fk_orders_customer_id` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `orders` ADD CONSTRAINT `fk_orders_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `orders` ADD CONSTRAINT `fk_orders_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `orders` ADD CONSTRAINT `fk_orders_approved_by_id` FOREIGN KEY (`approved_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `order_lines` ADD CONSTRAINT `fk_order_lines_order_id` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `order_lines` ADD CONSTRAINT `fk_order_lines_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `order_events` ADD CONSTRAINT `fk_order_events_order_id` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `order_events` ADD CONSTRAINT `fk_order_events_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `dispatches` ADD CONSTRAINT `fk_dispatches_order_id` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `dispatches` ADD CONSTRAINT `fk_dispatches_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `dispatches` ADD CONSTRAINT `fk_dispatches_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `dispatch_lines` ADD CONSTRAINT `fk_dispatch_lines_dispatch_id` FOREIGN KEY (`dispatch_id`) REFERENCES `dispatches` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `dispatch_lines` ADD CONSTRAINT `fk_dispatch_lines_order_line_id` FOREIGN KEY (`order_line_id`) REFERENCES `order_lines` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `invoices` ADD CONSTRAINT `fk_invoices_order_id` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `invoices` ADD CONSTRAINT `fk_invoices_dispatch_id` FOREIGN KEY (`dispatch_id`) REFERENCES `dispatches` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `invoices` ADD CONSTRAINT `fk_invoices_customer_id` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `invoices` ADD CONSTRAINT `fk_invoices_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `invoice_lines` ADD CONSTRAINT `fk_invoice_lines_invoice_id` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `invoice_lines` ADD CONSTRAINT `fk_invoice_lines_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `credit_notes` ADD CONSTRAINT `fk_credit_notes_invoice_id` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `credit_notes` ADD CONSTRAINT `fk_credit_notes_created_by_id` FOREIGN KEY (`created_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `fk_credit_note_lines_credit_note_id` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `fk_credit_note_lines_invoice_line_id` FOREIGN KEY (`invoice_line_id`) REFERENCES `invoice_lines` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `visits` ADD CONSTRAINT `fk_visits_customer_id` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `visits` ADD CONSTRAINT `fk_visits_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `sales_targets` ADD CONSTRAINT `fk_sales_targets_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `suppliers` ADD CONSTRAINT `fk_suppliers_organization_id` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_bills` ADD CONSTRAINT `fk_purchase_bills_supplier_id` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_bills` ADD CONSTRAINT `fk_purchase_bills_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_bill_lines` ADD CONSTRAINT `fk_purchase_bill_lines_bill_id` FOREIGN KEY (`bill_id`) REFERENCES `purchase_bills` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_bill_lines` ADD CONSTRAINT `fk_purchase_bill_lines_product_id` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_bill_lines` ADD CONSTRAINT `fk_purchase_bill_lines_account_id` FOREIGN KEY (`account_id`) REFERENCES `accounts` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_returns` ADD CONSTRAINT `fk_purchase_returns_bill_id` FOREIGN KEY (`bill_id`) REFERENCES `purchase_bills` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_return_lines` ADD CONSTRAINT `fk_purchase_return_lines_return_id` FOREIGN KEY (`return_id`) REFERENCES `purchase_returns` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `purchase_return_lines` ADD CONSTRAINT `fk_purchase_return_lines_bill_line_id` FOREIGN KEY (`bill_line_id`) REFERENCES `purchase_bill_lines` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `payroll_settings` ADD CONSTRAINT `fk_payroll_settings_organization_id` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `salary_structures` ADD CONSTRAINT `fk_salary_structures_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `payroll_runs` ADD CONSTRAINT `fk_payroll_runs_organization_id` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `payroll_lines` ADD CONSTRAINT `fk_payroll_lines_run_id` FOREIGN KEY (`run_id`) REFERENCES `payroll_runs` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `payroll_lines` ADD CONSTRAINT `fk_payroll_lines_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employee_advances` ADD CONSTRAINT `fk_employee_advances_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employee_photos` ADD CONSTRAINT `fk_employee_photos_employee_id` FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `stock_counts` ADD CONSTRAINT `fk_stock_counts_location_id` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `stock_count_lines` ADD CONSTRAINT `fk_stock_count_lines_count_id` FOREIGN KEY (`count_id`) REFERENCES `stock_counts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `rebate_slabs` ADD CONSTRAINT `fk_rebate_slabs_scheme_id` FOREIGN KEY (`scheme_id`) REFERENCES `rebate_schemes` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `fk_purchase_order_lines_purchase_order_id` FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_orders` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `fk_purchase_order_lines_material_id` FOREIGN KEY (`material_id`) REFERENCES `raw_materials` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `goods_receipts` ADD CONSTRAINT `fk_goods_receipts_purchase_order_id` FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_orders` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `goods_receipts` ADD CONSTRAINT `fk_goods_receipts_purchase_bill_id` FOREIGN KEY (`purchase_bill_id`) REFERENCES `purchase_bills` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `goods_receipt_lines` ADD CONSTRAINT `fk_goods_receipt_lines_goods_receipt_id` FOREIGN KEY (`goods_receipt_id`) REFERENCES `goods_receipts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `goods_receipt_lines` ADD CONSTRAINT `fk_goods_receipt_lines_material_id` FOREIGN KEY (`material_id`) REFERENCES `raw_materials` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `raw_material_movements` ADD CONSTRAINT `fk_raw_material_movements_material_id` FOREIGN KEY (`material_id`) REFERENCES `raw_materials` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
