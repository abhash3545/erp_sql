/** Turns mysql://user:pass@host:3306/db into the connection settings the MariaDB/MySQL driver wants. */
export function dbConfig(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname, port: u.port ? Number(u.port) : 3306, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''), connectionLimit: 10, connectTimeout: 5000, timezone: 'Z', allowPublicKeyRetrieval: true,
  };
}
