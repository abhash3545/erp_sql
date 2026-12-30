-- Manual cost per bag, collection targets, incentive rules, raw materials in kg, purchase orders and goods receipts.
ALTER TABLE sales_targets ADD COLUMN collections numeric(14,2) NOT NULL DEFAULT 0 CHECK (collections >= 0);

CREATE TABLE product_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  product_id uuid NOT NULL,
  cost_per_bag numeric(12,2) NOT NULL CHECK (cost_per_bag > 0),
  effective_from date NOT NULL,
  note varchar(300),
  created_by uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (product_id, effective_from)
);

CREATE TABLE incentive_rules (
  organization_id uuid PRIMARY KEY,
  per_bag numeric(10,2) NOT NULL DEFAULT 0 CHECK (per_bag >= 0),
  collection_pct numeric(6,3) NOT NULL DEFAULT 0 CHECK (collection_pct >= 0 AND collection_pct <= 100),
  min_achievement_pct numeric(6,2) NOT NULL DEFAULT 0 CHECK (min_achievement_pct >= 0),
  updated_by uuid,
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  code varchar(20) NOT NULL,
  name varchar(100) NOT NULL,
  reorder_kg numeric(14,3) NOT NULL DEFAULT 0 CHECK (reorder_kg >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE SEQUENCE purchase_order_seq;
CREATE SEQUENCE goods_receipt_seq;

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  number varchar(20) NOT NULL UNIQUE,
  supplier_id uuid NOT NULL,
  order_date date NOT NULL,
  expected_date date,
  status varchar(12) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PARTIAL','RECEIVED','CLOSED','CANCELLED')),
  note varchar(300),
  created_by uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE TABLE purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES raw_materials(id),
  qty_kg numeric(14,3) NOT NULL CHECK (qty_kg > 0),
  rate_per_kg numeric(12,3) NOT NULL CHECK (rate_per_kg > 0),
  UNIQUE (purchase_order_id, material_id)
);

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  number varchar(20) NOT NULL UNIQUE,
  purchase_order_id uuid REFERENCES purchase_orders(id),
  supplier_id uuid NOT NULL,
  location_id uuid NOT NULL,
  receipt_date date NOT NULL,
  vehicle_no varchar(20),
  note varchar(300),
  created_by uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE TABLE goods_receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goods_receipt_id uuid NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES raw_materials(id),
  received_kg numeric(14,3) NOT NULL CHECK (received_kg > 0),
  deduction_kg numeric(14,3) NOT NULL DEFAULT 0 CHECK (deduction_kg >= 0),
  net_kg numeric(14,3) NOT NULL CHECK (net_kg > 0),
  rate_per_kg numeric(12,3) NOT NULL CHECK (rate_per_kg > 0),
  moisture_pct numeric(5,2) CHECK (moisture_pct >= 0 AND moisture_pct <= 100),
  note varchar(200),
  CHECK (deduction_kg < received_kg)
);

CREATE TABLE raw_material_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  material_id uuid NOT NULL REFERENCES raw_materials(id),
  location_id uuid NOT NULL,
  kind varchar(12) NOT NULL CHECK (kind IN ('RECEIPT','ISSUE','ADJUSTMENT')),
  qty_kg numeric(14,3) NOT NULL CHECK (qty_kg <> 0),
  rate_per_kg numeric(12,3),
  movement_date date NOT NULL,
  ref_type varchar(20),
  ref_id uuid,
  note varchar(300),
  created_by uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX raw_material_movements_lookup ON raw_material_movements (material_id, location_id, movement_date);

-- Stock movements are history: never edited or deleted.
CREATE OR REPLACE FUNCTION raw_material_movements_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'raw material movements cannot be changed'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER raw_material_movements_no_edit BEFORE UPDATE OR DELETE ON raw_material_movements FOR EACH ROW EXECUTE FUNCTION raw_material_movements_immutable();
