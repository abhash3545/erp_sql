import type { PrismaClient } from '@prisma/client';

/**
 * Empties tables the way PostgreSQL's "TRUNCATE ... CASCADE" did: also every table that points at them.
 * Foreign key checks are off only for this one connection while it runs.
 */
export async function truncate(prisma: PrismaClient, tables: string) {
  const names = tables.split(',').map((t) => t.trim()).filter(Boolean);
  await prisma.$transaction(async (tx) => {
    const edges = await tx.$queryRawUnsafe<{ child: string; parent: string }[]>(
      'SELECT TABLE_NAME AS child, REFERENCED_TABLE_NAME AS parent FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL');
    const all = new Set(names);
    for (let grew = true; grew;) { grew = false; for (const e of edges) if (all.has(e.parent) && !all.has(e.child)) { all.add(e.child); grew = true; } }
    await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
    try { for (const t of all) await tx.$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``); } finally { await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1'); }
  }, { timeout: 60000 });
}
