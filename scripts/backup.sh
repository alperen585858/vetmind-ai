#!/usr/bin/env bash
# Back up a docker compose deployment: PostgreSQL (cases, users, reports, audit) and the
# backend's /app/data volume (quarantined DICOM files, feedback, lessons, local indexes).
#
#   scripts/backup.sh [BACKUP_ROOT]            default BACKUP_ROOT: ./backups
#
# Environment:
#   COMPOSE_FILE            compose file(s), as for docker compose (e.g. docker-compose.yml:docker-compose.protected.yml)
#   VETMIND_DB_USER / VETMIND_DB_NAME           default vetmind / vetmind
#   BACKUP_GPG_RECIPIENT    if set, every file is encrypted to this GPG key and the plain copy removed
#   BACKUP_KEEP_DAYS        if set, backup folders older than this many days are deleted afterwards
#   BACKUP_S3_URI           if set (e.g. s3://bucket/vetmind), the backup folder is also copied there with the
#                           AWS CLI; any S3-compatible store works with AWS_ENDPOINT_URL (MinIO, Cloudflare R2 …)
#
# The ChromaDB volume is not backed up: it is rebuilt from the knowledge base (reindex).
# Backups hold patient data: keep them encrypted and off this machine. See docs/OPERASYON_RUNBOOK.md.
set -euo pipefail

root="${1:-./backups}"
db_user="${VETMIND_DB_USER:-vetmind}"
db_name="${VETMIND_DB_NAME:-vetmind}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dest="${root%/}/vetmind-backup-${stamp}"

# MSYS_NO_PATHCONV: Git Bash on Windows would turn /app/data into a Windows path. No effect elsewhere.
dc() { MSYS_NO_PATHCONV=1 docker compose "$@"; }

mkdir -p "$dest"
chmod 700 "$dest"
echo "Yedek: $dest"

echo "1/3 PostgreSQL (pg_dump, özel biçim)…"
dc exec -T db pg_dump -U "$db_user" -d "$db_name" --format=custom --no-owner > "$dest/db.dump"
# A dump that pg_restore cannot list is not a backup.
dc exec -T db pg_restore --list < "$dest/db.dump" > /dev/null

echo "2/3 Backend veri klasörü (/app/data)…"
dc exec -T backend tar -C /app/data -czf - . > "$dest/data.tar.gz"
tar -tzf "$dest/data.tar.gz" > /dev/null

echo "3/3 Özet ve sağlama…"
version="$(dc exec -T backend python -c 'import app; print(app.__version__)' 2>/dev/null | tr -d '\r' || echo unknown)"
cat > "$dest/MANIFEST.txt" <<EOF
created_utc=$stamp
vetmind_version=$version
db=$db_name
files=db.dump data.tar.gz
EOF
(cd "$dest" && shasum -a 256 db.dump data.tar.gz > SHA256SUMS)

if [[ -n "${BACKUP_GPG_RECIPIENT:-}" ]]; then
  for f in db.dump data.tar.gz; do
    gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$dest/$f.gpg" "$dest/$f"
    rm -f "$dest/$f"
  done
  echo "Şifrelendi: $BACKUP_GPG_RECIPIENT"
fi

if [[ -n "${BACKUP_S3_URI:-}" ]]; then
  if [[ -z "${BACKUP_GPG_RECIPIENT:-}" ]]; then
    echo "BACKUP_S3_URI için BACKUP_GPG_RECIPIENT gerekli: hasta verisi makineden şifresiz çıkmaz." >&2
    exit 1
  fi
  echo "Makine dışına kopyalanıyor: ${BACKUP_S3_URI%/}/$(basename "$dest")/"
  aws s3 cp --recursive --only-show-errors "$dest" "${BACKUP_S3_URI%/}/$(basename "$dest")/"
fi

if [[ -n "${BACKUP_KEEP_DAYS:-}" ]]; then
  # Only folders this script made, only directly under the backup root.
  find "${root%/}" -mindepth 1 -maxdepth 1 -type d -name 'vetmind-backup-*' -mtime "+${BACKUP_KEEP_DAYS}" -print \
    -exec rm -rf {} +
fi

du -sh "$dest"
echo "Tamam."
