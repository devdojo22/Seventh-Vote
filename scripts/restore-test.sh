#!/usr/bin/env bash
# Proves a backup can be restored, without touching the real database: loads the dump into a scratch database
# (restore_test) next to the real one, prints each table's rows beside the live database's, then drops it.
#   bash scripts/restore-test.sh $HOME/backups/seventh-vote/seventh-vote-2026-12-21-0330.dump
# Small differences are rows added or removed since the backup was made.
set -euo pipefail

file="${1:?usage: bash scripts/restore-test.sh BACKUP_FILE}"
COMPOSE="${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"
COUNT_ROWS="
  select table_schema || '.' || table_name,
         (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name),
                                             false, true, '')))[1]::text
  from information_schema.tables
  where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')"

db() { $COMPOSE exec -T db sh -c "$1"; }
drop_scratch() { db 'dropdb -U "$POSTGRES_USER" --if-exists restore_test'; }

drop_scratch
db 'createdb -U "$POSTGRES_USER" restore_test'
trap drop_scratch EXIT
db 'pg_restore -U "$POSTGRES_USER" -d restore_test --no-owner --exit-on-error' < "$file"

restored=$(echo "$COUNT_ROWS" | db 'psql -U "$POSTGRES_USER" -d restore_test -At -F " "' | sort)
live=$(echo "$COUNT_ROWS" | db 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F " "' | sort)
[ -n "$restored" ] || { echo "Restore FAILED: no tables in the restored copy"; exit 1; }

printf '%-45s %10s %10s\n' TABLE RESTORED LIVE
join -a1 -a2 -e missing -o 0,1.2,2.2 <(echo "$restored") <(echo "$live") |
  awk '{ printf "%-45s %10s %10s\n", $1, $2, $3 }'
echo "Restore OK: $(echo "$restored" | wc -l) tables restored from $file"
