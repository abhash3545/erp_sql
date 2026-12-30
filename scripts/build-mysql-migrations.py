#!/usr/bin/env python3
"""Builds the MySQL/MariaDB migration folders from schema.prisma and the original PostgreSQL migrations
(kept in prisma/_postgres_migrations). Run once; the generated folders are committed."""
import re, glob, os, subprocess, shutil

SRC = 'prisma/_postgres_migrations'
OUT = 'prisma/migrations'

def split_sql(s):
    s = re.sub(r'--[^\n]*', '', s); parts = []; cur = ''; inb = False
    for tok in re.split(r'(\$\$|;)', s):
        if tok == '$$': inb = not inb; cur += tok
        elif tok == ';' and not inb: parts.append(cur.strip()); cur = ''
        else: cur += tok
    return [p for p in parts if p]

def balanced(s, i):
    d = 0
    for j in range(i, len(s)):
        if s[j] == '(': d += 1
        elif s[j] == ')':
            d -= 1
            if d == 0: return j
    raise ValueError

def expr(e):
    e = ' '.join(e.split()).replace('::text', '').replace('btrim(', 'TRIM(')
    e = re.sub(r'"(\w+)"', r'`\1`', e)
    e = re.sub(r"(`?\w+`?)\s*~\s*('(?:[^']|'')*')", lambda m: f"BINARY {m.group(1)} REGEXP {m.group(2)}", e)
    return e

checks = []  # (table, name|None, expr)
for f in sorted(glob.glob(SRC + '/*/migration.sql')):
    for st in split_sql(open(f).read()):
        m = re.match(r'(CREATE TABLE|ALTER TABLE)\s+"?(\w+)"?', st, re.I)
        if not m: continue
        t = m.group(2)
        for c in re.finditer(r'(?:CONSTRAINT\s+"?(\w+)"?\s+)?CHECK\s*\(', st, re.I):
            i = st.index('(', c.start() + (len(c.group(0)) - 1) if False else c.end() - 1)
            j = balanced(st, c.end() - 1)
            checks.append((t, c.group(1), expr(st[c.end():j])))

partial = {  # PostgreSQL partial unique indexes -> a 1/NULL flag column plus a unique key (NULLs never collide)
    'locations': ('one_central_warehouse', "IF(`type` = 'CENTRAL_WAREHOUSE', 1, NULL)", ['organization_id']),
    'invoices': ('one_live_per_dispatch', "IF(`status` = 'ISSUED', 1, NULL)", ['dispatch_id']),
    'purchase_bills': ('one_live_supplier_invoice', "IF(`status` = 'POSTED', 1, NULL)", ['supplier_id', 'supplier_invoice_no']),
    'payroll_runs': ('one_live_month', "IF(`status` <> 'CANCELLED', 1, NULL)", ['organization_id', 'month']),
    'customer_addresses': ('default_uq', "IF(`is_default` AND `is_active`, 1, NULL)", ['customer_id']),
}
plain_unique = [('employees', 'employees_uan_uq', ['organization_id', 'uan']), ('bank_statement_lines', 'bank_statement_lines_match_uq', ['matched_line_id'])]
append_only = ['audit_logs', 'price_rules', 'stock_movements', 'stock_documents', 'journal_entries', 'journal_lines', 'order_events', 'credit_notes', 'credit_note_lines',
               'invoice_lines', 'purchase_bill_lines', 'purchase_returns', 'purchase_return_lines', 'salary_structures', 'employee_advances', 'raw_material_movements']

def sig(msg): return f"SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '{msg}'"

rules = ['-- Rules the database enforces itself (CHECKs, one-live-row indexes, append-only tables).', 'SET sql_mode = CONCAT(@@sql_mode, \',NO_AUTO_VALUE_ON_ZERO\');']
seen = set(); n = 0
for t, name, e in checks:
    n += 1; nm = (name or f'{t}_chk{n}'); nm = nm[:60]
    while nm in seen: nm += 'x'
    seen.add(nm)
    rules.append(f'ALTER TABLE `{t}` ADD CONSTRAINT `{nm}` CHECK ({e});')
for t, (nm, ex, cols) in partial.items():
    rules.append(f'ALTER TABLE `{t}` ADD COLUMN `{nm}_flag` TINYINT AS ({ex}) VIRTUAL;')
    rules.append(f'ALTER TABLE `{t}` ADD UNIQUE KEY `{t}_{nm}` (' + ','.join(f'`{c}`' for c in cols) + f', `{nm}_flag`);')
for t, nm, cols in plain_unique:
    rules.append(f'ALTER TABLE `{t}` ADD UNIQUE KEY `{nm}` (' + ','.join(f'`{c}`' for c in cols) + ');')
rules.append('CREATE TABLE `app_sequences` (`name` VARCHAR(50) NOT NULL PRIMARY KEY, `value` BIGINT NOT NULL) DEFAULT CHARACTER SET utf8mb4;')
rules.append("INSERT INTO `app_sequences` (`name`, `value`) VALUES ('purchase_order_seq', 0), ('goods_receipt_seq', 0);")
for t in append_only:
    for ev in ('UPDATE', 'DELETE'):
        rules.append(f"CREATE TRIGGER `{t}_no_{ev.lower()}` BEFORE {ev} ON `{t}` FOR EACH ROW {sig(t + ' is append-only')};")
rules += [
 "CREATE TRIGGER `invoices_guard_del` BEFORE DELETE ON `invoices` FOR EACH ROW " + sig('invoices cannot be deleted') + ";",
 """CREATE TRIGGER `invoices_guard_upd` BEFORE UPDATE ON `invoices` FOR EACH ROW BEGIN
  IF NOT (NEW.number <=> OLD.number AND NEW.total <=> OLD.total AND NEW.taxable <=> OLD.taxable AND NEW.cgst <=> OLD.cgst AND NEW.sgst <=> OLD.sgst AND NEW.igst <=> OLD.igst AND NEW.customer_id <=> OLD.customer_id AND NEW.invoice_date <=> OLD.invoice_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'an issued invoice cannot be edited; cancel it and issue a new one';
  END IF;
  IF OLD.status = 'CANCELLED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a cancelled invoice cannot change'; END IF;
END;""",
 "CREATE TRIGGER `purchase_bills_guard_del` BEFORE DELETE ON `purchase_bills` FOR EACH ROW " + sig('purchase bills cannot be deleted') + ";",
 """CREATE TRIGGER `purchase_bills_guard_upd` BEFORE UPDATE ON `purchase_bills` FOR EACH ROW BEGIN
  IF NOT (NEW.supplier_id <=> OLD.supplier_id AND NEW.supplier_invoice_no <=> OLD.supplier_invoice_no AND NEW.bill_date <=> OLD.bill_date AND NEW.total <=> OLD.total AND NEW.taxable <=> OLD.taxable AND NEW.cgst <=> OLD.cgst AND NEW.sgst <=> OLD.sgst AND NEW.igst <=> OLD.igst) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a posted purchase bill cannot be edited; cancel it and enter it again';
  END IF;
  IF OLD.status = 'CANCELLED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a cancelled purchase bill cannot change'; END IF;
END;""",
 """CREATE TRIGGER `payroll_lines_guard_upd` BEFORE UPDATE ON `payroll_lines` FOR EACH ROW BEGIN
  IF (SELECT status FROM payroll_runs WHERE id = OLD.run_id) <> 'DRAFT' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payroll lines of a posted run cannot change'; END IF;
END;""",
 """CREATE TRIGGER `payroll_lines_guard_del` BEFORE DELETE ON `payroll_lines` FOR EACH ROW BEGIN
  IF (SELECT status FROM payroll_runs WHERE id = OLD.run_id) <> 'DRAFT' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payroll lines of a posted run cannot change'; END IF;
END;""",
 """CREATE TRIGGER `payroll_runs_guard_del` BEFORE DELETE ON `payroll_runs` FOR EACH ROW BEGIN
  IF OLD.status <> 'DRAFT' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'only a draft payroll run can be deleted'; END IF;
END;""",
 """CREATE TRIGGER `payroll_runs_guard_upd` BEFORE UPDATE ON `payroll_runs` FOR EACH ROW BEGIN
  IF OLD.status = 'CANCELLED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a cancelled payroll run cannot change'; END IF;
  IF OLD.status = 'POSTED' AND (NEW.month <> OLD.month OR NEW.status = 'DRAFT') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a posted payroll run cannot go back to draft'; END IF;
END;""",
]

def values_to_select(vals_sql, cols):
    rows = re.findall(r'\(((?:[^()\']|\'[^\']*\')*)\)', vals_sql)
    sels = []
    for k, r in enumerate(rows):
        items = re.findall(r"'(?:[^']|'')*'|[^,\s][^,]*", r)
        items = [x.strip() for x in items]
        sels.append('SELECT ' + ', '.join(f'{v} AS `{c}`' if k == 0 else v for v, c in zip(items, cols)))
    return '(' + ' UNION ALL '.join(sels) + ')'

seed = []
for f in sorted(glob.glob(SRC + '/*/migration.sql')):
    for st in split_sql(open(f).read()):
        if not re.match(r'(INSERT|UPDATE|DELETE)', st, re.I): continue
        s = ' '.join(st.split())
        s = s.replace('gen_random_uuid()', 'UUID()').replace('"', '`')
        s = re.sub(r'unnest\(ARRAY\[([^\]]*)\]\) n', lambda m: '(' + ' UNION ALL '.join(('SELECT ' + x.strip() + (' AS n' if i == 0 else '')) for i, x in enumerate(m.group(1).split(','))) + ') n', s)
        s = re.sub(r'\(VALUES\s*(.*?)\s*\)\s*AS\s+(\w+)\((.*?)\)', lambda m: values_to_select(m.group(1), [c.strip() for c in m.group(3).split(',')]) + ' AS ' + m.group(2), s)
        s = re.sub(r'\s+ON CONFLICT(?: \(\w+\))? DO NOTHING', '', s)
        if s.upper().startswith('INSERT INTO') and 'VALUES' not in s.upper().split('SELECT')[0]: s = s.replace('INSERT INTO', 'INSERT IGNORE INTO', 1)
        if s.upper().startswith('INSERT INTO') and 'IGNORE' not in s.upper()[:20]: s = s.replace('INSERT INTO', 'INSERT IGNORE INTO', 1)
        s = re.sub(r'DELETE `role_permissions` rp USING roles r WHERE (.*)', r'DELETE rp FROM `role_permissions` rp JOIN roles r ON rp.role_id = r.id WHERE \1', s.replace('DELETE FROM `role_permissions` rp USING roles r', 'DELETE `role_permissions` rp USING roles r'))
        s = s.replace('rp.role_id = r.id AND ', '', 1) if 'JOIN roles r ON rp.role_id = r.id WHERE rp.role_id = r.id AND' in s else s
        seed.append(s + ';')

base = subprocess.check_output(['python3', 'scripts/schema-to-mysql.py']).decode()
# MySQL/MariaDB refuse a CHECK on a column that has a cascading or SET NULL foreign key: use RESTRICT there.
def _fix(m):
    t, cols = m.group(1), re.findall(r'`(\w+)`', m.group(2))
    used = any(re.search(r'`?\b' + c + r'\b`?', e) for (ct, _n, e) in checks if ct == t for c in cols)
    return m.group(0).replace('ON DELETE SET NULL', 'ON DELETE RESTRICT').replace('ON DELETE CASCADE', 'ON DELETE RESTRICT') if used else m.group(0)
base = re.sub(r'ALTER TABLE `(\w+)` ADD CONSTRAINT `\w+` FOREIGN KEY \(([^)]*)\) REFERENCES[^;]*;', _fix, base)
for d in glob.glob(OUT + '/2*'): shutil.rmtree(d)
for name, body in [('20261212000000_baseline', base), ('20261212000100_rules', '\n'.join(rules) + '\n'), ('20261212000200_seed', '\n'.join(seed) + '\n')]:
    os.makedirs(f'{OUT}/{name}', exist_ok=True); open(f'{OUT}/{name}/migration.sql', 'w').write(body)
print(len(checks), 'checks;', len(seed), 'seed statements')
