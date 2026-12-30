// Applies prisma/migrations/*/migration.sql in order to the database in DATABASE_URL (or the URL given),
// remembering what was applied in the table _applied_migrations. Safe to run again.
const fs = require('node:fs');
const path = require('node:path');
const mariadb = require('mariadb');

function config(url) {
  const u = new URL(url);
  return { host: u.hostname, port: u.port ? Number(u.port) : 3306, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.replace(/^\//, ''), multipleStatements: true, connectTimeout: 8000 };
}

async function applyMigrations(url, { reset = false, quiet = false } = {}) {
  const cfg = config(url);
  if (reset) {
    const admin = await mariadb.createConnection({ ...cfg, database: undefined });
    try { await admin.query(`DROP DATABASE IF EXISTS \`${cfg.database}\``); await admin.query(`CREATE DATABASE \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`); } finally { await admin.end(); }
  }
  const conn = await mariadb.createConnection(cfg);
  const done = [];
  try {
    await conn.query('CREATE TABLE IF NOT EXISTS `_applied_migrations` (`name` VARCHAR(200) NOT NULL PRIMARY KEY, `applied_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))');
    const have = new Set((await conn.query('SELECT name FROM _applied_migrations')).map((r) => r.name));
    const dir = path.join(__dirname, '..', 'prisma', 'migrations');
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name, 'migration.sql');
      if (!fs.existsSync(file) || have.has(name)) continue;
      try { await conn.query(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`Migration ${name} failed: ${e.message}`); }
      await conn.query('INSERT INTO _applied_migrations (name) VALUES (?)', [name]);
      done.push(name); if (!quiet) console.log('applied', name);
    }
    if (!done.length && !quiet) console.log('Database is up to date.');
  } finally { await conn.end(); }
  return done;
}

module.exports = { applyMigrations };
if (require.main === module) {
  require('dotenv').config();
  applyMigrations(process.argv[2] || process.env.DATABASE_URL).catch((e) => { console.error(e.message); process.exit(1); });
}
