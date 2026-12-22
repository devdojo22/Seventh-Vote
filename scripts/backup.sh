#!/usr/bin/env bash
# Daily database backup. Run it on the server from the project folder, by cron:
#   30 3 * * * cd $HOME/seventh-vote && bash scripts/backup.sh >> $HOME/backups/backup.log 2>&1
# It saves a compressed dump, keeps KEEP_DAYS days of them on the server, copies each one off the server when
# BACKUP_REMOTE is set (an rclone remote, e.g. "b2:seventh-vote-backups", set up once with `rclone config`), and
# calls BACKUP_PING_URL when everything worked: the ping service (e.g. healthchecks.io) emails us when a day's
# ping doesn't come. Set the two variables at the top of the crontab.
# Prove a backup restores with scripts/restore-test.sh.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/seventh-vote}"
KEEP_DAYS="${KEEP_DAYS:-14}"
COMPOSE="${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"

mkdir -p "$BACKUP_DIR"
name="seventh-vote-$(date +%F-%H%M).dump"

$COMPOSE exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$BACKUP_DIR/$name.part"
# A dump pg_restore can't read is not a backup.
$COMPOSE exec -T db pg_restore --list < "$BACKUP_DIR/$name.part" > /dev/null
mv "$BACKUP_DIR/$name.part" "$BACKUP_DIR/$name"
echo "$(date '+%F %T') saved $BACKUP_DIR/$name ($(du -h "$BACKUP_DIR/$name" | cut -f1))"

find "$BACKUP_DIR" -name 'seventh-vote-*.dump' -mtime +"$KEEP_DAYS" -delete

if [ -n "${BACKUP_REMOTE:-}" ]; then
  docker run --rm -v "$HOME/.config/rclone:/config/rclone" -v "$BACKUP_DIR:/data" rclone/rclone \
    copy "/data/$name" "$BACKUP_REMOTE"
  echo "copied to $BACKUP_REMOTE"
fi

if [ -n "${BACKUP_PING_URL:-}" ]; then
  curl -fsS -m 10 --retry 3 "$BACKUP_PING_URL" > /dev/null
fi
