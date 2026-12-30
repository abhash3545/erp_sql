const { applyMigrations } = require('../scripts/apply-migrations');
require('dotenv').config();

/** Rebuilds the test database from the committed migration SQL, in order. */
module.exports = async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL must be set and its database name must end in _test');
  }
  process.env.DATABASE_URL = url;
  process.env.NODE_ENV = 'test';
  await applyMigrations(url, { reset: true, quiet: true });
};
