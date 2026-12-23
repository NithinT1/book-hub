#!/bin/bash
# Optional: save a full copy of your hub's database (SQL) that can rebuild it after a mistake or an accident.
# Read-only for the hub. Run it from anywhere, by hand or weekly (see scripts/book-hub-backup.plist.example).
# Needs Wrangler signed in to your Cloudflare account once (`npx wrangler login`).
#
# Settings live outside the project, in ~/.config/book-hub/backup.conf:
#   PROJECT_DIR="$HOME/code/book-hub"         # where you downloaded Book Hub
#   DB_BACKUP_DIR="$HOME/.config/book-hub/backups"
#   DB_BACKUP_KEEP=8                           # how many weekly copies to keep
#   DB_NAME="book-hub"                         # optional
set -euo pipefail
fail() { echo "$(date '+%Y-%m-%d %H:%M') DATABASE BACKUP FAILED: $*" >&2; exit 1; }
CONF="${BOOK_HUB_CONF:-$HOME/.config/book-hub/backup.conf}"
[ -f "$CONF" ] || fail "missing $CONF — see the comments at the top of this script."
# backup.conf runs as shell code: keep it your own file, private to you (chmod 600).
# shellcheck source=/dev/null
source "$CONF"
: "${PROJECT_DIR:?set PROJECT_DIR in $CONF}" "${DB_BACKUP_DIR:?set DB_BACKUP_DIR in $CONF}"
KEEP="${DB_BACKUP_KEEP:-8}"
NAME="${DB_NAME:-book-hub}"
# Scheduled jobs start with a bare PATH: add the usual places Node lives.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -1)"
command -v npx >/dev/null || fail "Node (npx) not found"
cd "$PROJECT_DIR" || fail "can't open $PROJECT_DIR"
CONFIG=wrangler.jsonc; [ -f wrangler.local.jsonc ] && CONFIG=wrangler.local.jsonc
mkdir -p "$DB_BACKUP_DIR" && chmod 700 "$DB_BACKUP_DIR" || fail "can't use $DB_BACKUP_DIR"
OUT="$DB_BACKUP_DIR/weekly-$(date '+%Y-%m-%d').sql"
TMP="$OUT.partial"
trap 'rm -f "$TMP"' EXIT
npx wrangler d1 export "$NAME" --remote --config "$CONFIG" --output "$TMP" >/dev/null 2>&1 || fail "wrangler export failed (signed in? run: npx wrangler login)"
grep -q "CREATE TABLE" "$TMP" || fail "the export is empty or not SQL"
mv "$TMP" "$OUT" && chmod 600 "$OUT" || fail "can't write $OUT"
# Keep only the newest weekly copies (release backups made by hand are never touched).
ls -1t "$DB_BACKUP_DIR"/weekly-*.sql 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f -- "$old"; done
echo "$(date '+%Y-%m-%d %H:%M') database saved: $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
