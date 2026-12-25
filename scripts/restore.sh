#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh into the running docker compose deployment.
#
#   scripts/restore.sh BACKUP_DIR
#
# REPLACES the current database and /app/data contents. Asks for confirmation first.
# Encrypted backups (*.gpg) are decrypted with your GPG key. Environment as in backup.sh.
set -euo pipefail

src="${1:?Kullanım: scripts/restore.sh BACKUP_DIR}"
db_user="${VETMIND_DB_USER:-vetmind}"
db_name="${VETMIND_DB_NAME:-vetmind}"
# MSYS_NO_PATHCONV: Git Bash on Windows would turn /app/data into a Windows path. No effect elsewhere.
dc() { MSYS_NO_PATHCONV=1 docker compose "$@"; }

[[ -d "$src" ]] || { echo "Klasör yok: $src" >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for f in db.dump data.tar.gz; do
  if [[ -f "$src/$f" ]]; then
    cp "$src/$f" "$work/$f"
  elif [[ -f "$src/$f.gpg" ]]; then
    gpg --batch --yes --decrypt --output "$work/$f" "$src/$f.gpg"
  else
    echo "Eksik dosya: $f" >&2
    exit 1
  fi
done
cp "$src/SHA256SUMS" "$work/"
(cd "$work" && shasum -a 256 -c SHA256SUMS)
[[ -f "$src/MANIFEST.txt" ]] && cat "$src/MANIFEST.txt"

echo
echo "Bu işlem mevcut veritabanını ve /app/data içeriğini SİLİP yedekle değiştirir."
read -r -p "Devam etmek için 'evet' yazın: " answer
[[ "$answer" == "evet" ]] || { echo "Vazgeçildi."; exit 1; }

echo "1/4 Backend durduruluyor…"
dc stop backend

echo "2/4 Veritabanı geri yükleniyor…"
dc exec -T db pg_restore -U "$db_user" -d "$db_name" --clean --if-exists --no-owner --single-transaction \
  < "$work/db.dump"

echo "3/4 Veri klasörü geri yükleniyor…"
# The backend is stopped, so use a one-off container on the same volume.
dc run --rm --no-deps -T --entrypoint sh backend -c \
  'find /app/data -mindepth 1 -delete && tar -C /app/data -xzf -' < "$work/data.tar.gz"

echo "4/4 Backend başlatılıyor…"
dc start backend
echo "Tamam. Bilgi bankası ChromaDB kullanıyorsa yönetim panelinden yeniden indeksleyin."
