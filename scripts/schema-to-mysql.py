#!/usr/bin/env python3
"""Reads prisma/schema.prisma and prints the MySQL/MariaDB CREATE TABLE script for it.
Used to build the baseline migration (prisma migrate diff cannot run on this network)."""
import re, sys, hashlib

src = open(sys.argv[1] if len(sys.argv) > 1 else 'prisma/schema.prisma').read()
enums, models = {}, {}
for m in re.finditer(r'^enum (\w+) \{(.*?)^\}', src, re.S | re.M):
    vals = []
    for l in m.group(2).strip().splitlines():
        l = l.strip()
        if not l or l.startswith('//') or l.startswith('@@'): continue
        n = l.split()[0]; mp = re.search(r'@map\("([^"]+)"\)', l)
        vals.append(mp.group(1) if mp else n)
    enums[m.group(1)] = vals
for m in re.finditer(r'^model (\w+) \{(.*?)^\}', src, re.S | re.M):
    models[m.group(1)] = m.group(2)

def tname(name, body):
    mp = re.search(r'@@map\("([^"]+)"\)', body); return mp.group(1) if mp else name

tables = {n: tname(n, b) for n, b in models.items()}
def attrs_of(rest):
    return rest
out, fks, extra_idx = [], [], []
# Real FK actions come from the original PostgreSQL migrations (they are the tested behaviour).
import glob
pgfk = {}
for f in glob.glob('prisma/_postgres_migrations/*/migration.sql'):
    txt = re.sub(r'--[^\n]*', '', open(f).read())
    for st in re.split(r';\s*\n', txt):
        mt = re.match(r'\s*(?:CREATE TABLE|ALTER TABLE)\s+"?(\w+)"?', st, re.I)
        if not mt: continue
        for m in re.finditer(r'FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+"?(\w+)"?\s*\(([^)]*)\)([^,;]*)', st, re.I):
            cols = tuple(c.strip().strip('"') for c in m.group(1).split(','))
            od = re.search(r'ON DELETE (SET NULL|CASCADE|RESTRICT|NO ACTION)', m.group(4), re.I); ou = re.search(r'ON UPDATE (SET NULL|CASCADE|RESTRICT|NO ACTION)', m.group(4), re.I)
            pgfk[(mt.group(1), cols)] = (od.group(1).upper() if od else 'NO ACTION', ou.group(1).upper() if ou else 'NO ACTION')
        for m in re.finditer(r'"?(\w+)"?\s+(?:uuid|UUID)[^,]*?REFERENCES\s+"?(\w+)"?\s*\(\w+\)([^,;]*)', st, re.I):
            od = re.search(r'ON DELETE (SET NULL|CASCADE|RESTRICT|NO ACTION)', m.group(3), re.I)
            pgfk.setdefault((mt.group(1), (m.group(1),)), (od.group(1).upper() if od else 'NO ACTION', 'NO ACTION'))

def ident(s, limit=64):
    return s if len(s) <= limit else s[:limit - 9] + '_' + hashlib.md5(s.encode()).hexdigest()[:8]

for name, body in models.items():
    t = tables[name]; cols, colmap, pk, uniques, indexes = [], {}, None, [], []
    fields = []
    for line in body.splitlines():
        line = line.split('//')[0].strip()
        if not line or line.startswith('@@'): continue
        m = re.match(r'(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$', line)
        if not m: continue
        fields.append(m.groups())
    for fname, ftype, lst, opt, rest in fields:
        if lst or ftype in models: continue  # relation
        mp = re.search(r'@map\("([^"]+)"\)', rest); col = mp.group(1) if mp else fname; colmap[fname] = col
    for fname, ftype, lst, opt, rest in fields:
        if lst: continue
        if ftype in models:
            r = re.search(r'@relation\(([^)]*)\)', rest)
            if not r or 'fields' not in r.group(1): continue
            a = r.group(1)
            ff = re.search(r'fields:\s*\[([^\]]*)\]', a).group(1).replace(' ', '').split(',')
            rf = re.search(r'references:\s*\[([^\]]*)\]', a).group(1).replace(' ', '').split(',')
            od = re.search(r'onDelete:\s*(\w+)', a); ou = re.search(r'onUpdate:\s*(\w+)', a)
            # required relation -> RESTRICT by default; optional -> SET NULL
            dflt = 'SET NULL' if opt else 'RESTRICT'
            conv = {'Cascade': 'CASCADE', 'Restrict': 'RESTRICT', 'SetNull': 'SET NULL', 'NoAction': 'NO ACTION'}
            tgt = ftype
            # referenced columns need their @map names: resolved later
            fks.append((name, ff, tgt, rf, conv.get(od.group(1), dflt) if od else dflt, 'RESTRICT'))
            continue
        col = colmap[fname]
        nat = re.search(r'@db\.(\w+)(?:\(([^)]*)\))?', rest); n, na = (nat.group(1), nat.group(2)) if nat else (None, None)
        if ftype in enums: ty = 'ENUM(' + ','.join("'" + v + "'" for v in enums[ftype]) + ')'
        elif ftype == 'String': ty = {'VarChar': f'VARCHAR({na})', 'Char': f'CHAR({na})', 'Text': 'TEXT'}.get(n, 'VARCHAR(191)')
        elif ftype == 'Int': ty = 'SMALLINT' if n == 'SmallInt' else 'INT'
        elif ftype == 'BigInt': ty = 'BIGINT'
        elif ftype == 'Boolean': ty = 'BOOLEAN'
        elif ftype == 'DateTime': ty = 'DATE' if n == 'Date' else f'DATETIME({na or 3})'
        elif ftype == 'Decimal': ty = f'DECIMAL({na})' if na else 'DECIMAL(65,30)'
        elif ftype == 'Float': ty = 'DOUBLE'
        elif ftype == 'Bytes': ty = 'LONGBLOB'
        elif ftype == 'Json': ty = 'JSON'
        else: raise SystemExit(f'unknown type {ftype} on {name}.{fname}')
        d = re.search(r'@default\((.*?)\)(?=\s*(@|$))', rest)
        df = ''
        if d:
            v = d.group(1)
            if v == 'now()': df = ' DEFAULT CURRENT_TIMESTAMP(3)'
            elif v == 'autoincrement()': df = ' AUTO_INCREMENT'
            elif v in ('uuid()', 'cuid()'): df = ''
            elif v in ('true', 'false'): df = ' DEFAULT ' + ('1' if v == 'true' else '0')
            elif re.fullmatch(r'-?\d+(\.\d+)?', v): df = ' DEFAULT ' + v
            elif v.startswith('"'): df = ' DEFAULT ' + "'" + v.strip('"') + "'"
            elif ftype in enums:
                ev = v; 
                em = re.search(r'^enum ' + ftype + r' \{(.*?)^\}', src, re.S | re.M).group(1)
                mm = re.search(r'^\s*' + re.escape(ev) + r'\b.*?@map\("([^"]+)"\)', em, re.M)
                df = " DEFAULT '" + (mm.group(1) if mm else ev) + "'"
            else: raise SystemExit(f'default {v} on {name}.{fname}')
        cols.append(f'  `{col}` {ty} {"NULL" if opt else "NOT NULL"}{df}')
        if '@id' in rest: pk = [col]
        if re.search(r'@unique\b', rest): uniques.append([col])
    for l in body.splitlines():
        l = l.split('//')[0].strip()
        def lst(k):
            m = re.match(r'@@' + k + r'\(\[([^\]]*)\]', l)
            return [colmap.get(x.strip(), x.strip()) for x in m.group(1).split(',')] if m else None
        if lst('id'): pk = lst('id')
        if lst('unique'): uniques.append(lst('unique'))
        if lst('index'): indexes.append(lst('index'))
    lines = list(cols)
    if pk: lines.append('  PRIMARY KEY (' + ','.join(f'`{c}`' for c in pk) + ')')
    for u in uniques: lines.append(f'  UNIQUE KEY `{ident("uq_" + t + "_" + "_".join(u))}` (' + ','.join(f'`{c}`' for c in u) + ')')
    for i in indexes: lines.append(f'  KEY `{ident("ix_" + t + "_" + "_".join(i))}` (' + ','.join(f'`{c}`' for c in i) + ')')
    out.append(f'CREATE TABLE `{t}` (\n' + ',\n'.join(lines) + '\n) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n')

def colname(model, f):
    for fname, ftype, lst, opt, rest in re.findall(r'^[ \t]*(\w+)[ \t]+(\w+)(\[\])?(\?)?[ \t]*(.*)$', models[model], re.M):
        if fname == f:
            mp = re.search(r'@map\("([^"]+)"\)', rest); return mp.group(1) if mp else fname
    raise SystemExit(f'column {model}.{f}')
for n, (model, ff, tgt, rf, od, ou) in enumerate(fks):
    t = tables[model]; cs = [colname(model, f) for f in ff]; rs = [colname(tgt, f) for f in rf]
    if (t, tuple(cs)) in pgfk: od, ou = pgfk[(t, tuple(cs))]; od = 'RESTRICT' if od == 'NO ACTION' else od; ou = 'RESTRICT'
    out.append(f'ALTER TABLE `{t}` ADD CONSTRAINT `{ident("fk_" + t + "_" + "_".join(cs))}` FOREIGN KEY (' + ','.join(f'`{c}`' for c in cs) + f') REFERENCES `{tables[tgt]}` (' + ','.join(f'`{c}`' for c in rs) + f') ON DELETE {od} ON UPDATE {ou};')
print('\n'.join(out))
