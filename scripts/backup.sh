#!/usr/bin/env bash
# Daily database backup. Usage: DATABASE_URL=mysql://user:pass@host:3306/db ./scripts/backup.sh [folder]
# Keeps the last 14 backups. Schedule with cron, e.g.  0 2 * * * cd /path/to/akela-erp && ./scripts/backup.sh /var/backups/akela
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL}"
DIR="${1:-./backups}"; mkdir -p "$DIR"
FILE="$DIR/akela-$(date +%Y%m%d-%H%M%S).sql.gz"
trap 'rm -f "$FILE"' ERR
# Reads the connection settings without putting the password on the command line.
eval "$(node -e "const u=new URL(process.env.DATABASE_URL);const q=(s)=>\"'\"+String(s).replace(/'/g,\"'\\\\''\")+\"'\";console.log('H='+q(u.hostname)+' P='+q(u.port||3306)+' U='+q(decodeURIComponent(u.username))+' W='+q(decodeURIComponent(u.password))+' D='+q(u.pathname.slice(1)))")"
CNF="$(mktemp)"; trap 'rm -f "$FILE" "$CNF"' ERR; trap 'rm -f "$CNF"' EXIT; chmod 600 "$CNF"
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword=%s\n' "$H" "$P" "$U" "$W" > "$CNF"
mysqldump --defaults-extra-file="$CNF" --single-transaction --routines --triggers --hex-blob --default-character-set=utf8mb4 --add-drop-table "$D" | gzip > "$FILE"
test "$(gunzip -c "$FILE" | wc -c)" -gt 100 || { rm -f "$FILE"; echo "Backup is empty, something went wrong" >&2; exit 1; }
ls -1t "$DIR"/akela-*.sql.gz | tail -n +15 | xargs -r rm --
echo "Backup written to $FILE"
