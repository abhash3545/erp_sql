import { Prisma } from '@prisma/client';

type Db = { $queryRawUnsafe: <T>(q: string, ...v: unknown[]) => Promise<T>; $executeRawUnsafe: (q: string, ...v: unknown[]) => Promise<number> };

/** Whitelisted so no caller input ever reaches the SQL text. */
const kinds = {
  employee: { table: 'employees', column: 'code', org: true, prefix: 'EMP-', pad: 4 },
  warehouse: { table: 'locations', column: 'code', org: true, prefix: 'WH-', pad: 3 },
  godown: { table: 'locations', column: 'code', org: true, prefix: 'GD-', pad: 3 },
  outlet: { table: 'locations', column: 'code', org: true, prefix: 'OUT-', pad: 3 },
  product: { table: 'products', column: 'sku', org: false, prefix: 'FD-', pad: 3 },
  material: { table: 'raw_materials', column: 'code', org: true, prefix: 'RM-', pad: 3 },
  asset: { table: 'fixed_assets', column: 'code', org: true, prefix: 'FA-', pad: 3 },
} as const;
export type CodeKind = keyof typeof kinds;

/** Next free code such as EMP-0007. Call inside the transaction that creates the row. */
export async function nextCode(tx: Prisma.TransactionClient | Db, kind: CodeKind, organizationId: string): Promise<string> {
  const k = kinds[kind]; const db = tx as unknown as Db;
  // Serialise on a counter row for this kind of code; the lock is held until the surrounding transaction ends.
  const key = `code:${k.table}:${k.prefix}`;
  await db.$executeRawUnsafe('INSERT IGNORE INTO app_sequences (name, value) VALUES (?, 0)', key);
  await db.$queryRawUnsafe('SELECT value FROM app_sequences WHERE name = ? FOR UPDATE', key);
  const re = `^${k.prefix}[0-9]+$`;
  const r = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT CAST(COALESCE(MAX(CAST(SUBSTRING(${k.column}, ?) AS UNSIGNED)), 0) + 1 AS SIGNED) AS n FROM ${k.table} WHERE BINARY ${k.column} REGEXP ?${k.org ? ' AND organization_id = ?' : ''}`,
    ...(k.org ? [k.prefix.length + 1, re, organizationId] : [k.prefix.length + 1, re]));
  return k.prefix + String(Number(r[0]!.n)).padStart(k.pad, '0');
}
