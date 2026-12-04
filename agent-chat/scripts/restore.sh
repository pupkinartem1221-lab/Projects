#!/usr/bin/env bash
# Восстановление последнего бэкапа из ветки репозитория в DATA_DIR.
set -euo pipefail

: "${DATA_DIR:?}" "${BACKUP_KEY:?}" "${GITHUB_TOKEN:?}" "${GITHUB_REPOSITORY:?}"
BRANCH="${BACKUP_BRANCH:-agent-chat-data}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$DATA_DIR"

URL="${BACKUP_REMOTE:-https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git}"
if ! git ls-remote --exit-code --heads "$URL" "$BRANCH" >/dev/null 2>&1; then
  echo "[restore] бэкапа пока нет — начинаем с чистой базы"
  exit 0
fi
git clone -q --depth 1 --branch "$BRANCH" "$URL" "$WORK/repo"
cd "$WORK/repo"
sha256sum --quiet -c SHA256SUMS
cat backup.enc.part-* > "$WORK/backup.enc"
if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_KEY -in "$WORK/backup.enc" -out "$WORK/backup.tgz"; then
  echo "::error::Не удалось расшифровать бэкап: BACKUP_KEY не совпадает с тем, которым он создан." >&2
  exit 1
fi
# Защита от «злых» архивов: только относительные пути без '..'.
if tar -tzf "$WORK/backup.tgz" | grep -qE '(^/|(^|/)\.\.(/|$))'; then
  echo "::error::Архив содержит недопустимые пути" >&2
  exit 1
fi
sudo tar --extract --gzip --file "$WORK/backup.tgz" --directory "$DATA_DIR" --no-same-owner
sudo chown "$(id -u):$(id -g)" "$DATA_DIR" "$DATA_DIR"/agent-chat.db 2>/dev/null || true
if [ -d "$DATA_DIR/users" ]; then
  sudo chown -R "$(id -u):$(id -g)" "$DATA_DIR/users"
  chmod 700 "$DATA_DIR/users"
  chmod 600 "$DATA_DIR"/users/*.db 2>/dev/null || true
fi
sudo chown "$(id -u):$(id -g)" "$DATA_DIR/workspaces" 2>/dev/null || true
chmod 700 "$DATA_DIR"
echo "[restore] восстановлено из $(grep -m1 'Создан' README.md || echo 'бэкапа')"
