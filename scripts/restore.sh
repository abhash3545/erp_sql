#!/usr/bin/env bash
# Restore a backup into a database. THIS REPLACES THE DATA IN THAT DATABASE.
# Usage: DATABASE_URL=mysql://user:pass@host:3306/db ./scripts/restore.sh backups/akela-YYYYMMDD-HHMMSS.sql.gz
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL}"; FILE="${1:?Give the backup file}"
read -r -p "This overwrites the database. Type YES to continue: " a; [ "$a" = "YES" ] || exit 1
eval "$(node -e "const u=new URL(process.env.DATABASE_URL);const q=(s)=>\"'\"+String(s).replace(/'/g,\"'\\\\''\")+\"'\";console.log('H='+q(u.hostname)+' P='+q(u.port||3306)+' U='+q(decodeURIComponent(u.username))+' W='+q(decodeURIComponent(u.password))+' D='+q(u.pathname.slice(1)))")"
CNF="$(mktemp)"; trap 'rm -f "$CNF"' EXIT; chmod 600 "$CNF"
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword=%s\n' "$H" "$P" "$U" "$W" > "$CNF"
gunzip -c "$FILE" | mysql --defaults-extra-file="$CNF" --default-character-set=utf8mb4 "$D"
echo "Restored from $FILE"
