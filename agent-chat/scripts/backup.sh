#!/usr/bin/env bash
# Зашифрованный бэкап базы и рабочих папок в отдельную ветку репозитория.
#   DATA_DIR      — папка данных чата
#   BACKUP_KEY    — пароль шифрования (секрет репозитория)
#   BACKUP_BRANCH — ветка для бэкапов (по умолчанию agent-chat-data)
#   GITHUB_TOKEN, GITHUB_REPOSITORY — даёт GitHub Actions
set -euo pipefail

: "${DATA_DIR:?}" "${BACKUP_KEY:?}" "${GITHUB_TOKEN:?}" "${GITHUB_REPOSITORY:?}"
BRANCH="${BACKUP_BRANCH:-agent-chat-data}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'sudo rm -rf "$WORK"' EXIT

mkdir -p "$WORK/stage" "$WORK/repo"
# 1. Снимки баз без остановки сервера: общая и по одной на каждого пользователя.
node --disable-warning=ExperimentalWarning "$HERE/snapshot.js" "$DATA_DIR" "$WORK/stage"

# 2. Архив: снимки баз + рабочие папки (без кэшей, их можно восстановить).
#    Файлы в песочницах принадлежат root, поэтому sudo.
TAR_INPUTS=(-C "$WORK/stage" .)
if [ -d "$DATA_DIR/workspaces" ]; then TAR_INPUTS+=(-C "$DATA_DIR" workspaces); fi
sudo tar --create --gzip --file "$WORK/backup.tgz" \
  --exclude='*/node_modules' --exclude='*/.cache' --exclude='*/__pycache__' --exclude='*/.venv' \
  --exclude='*/.npm' --exclude='*/.pip-cache' \
  "${TAR_INPUTS[@]}"
sudo chown "$(id -u):$(id -g)" "$WORK/backup.tgz"

# 3. Шифрование AES-256 (ключ из BACKUP_KEY) и нарезка на части < 100 МБ (лимит GitHub).
openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 -pass env:BACKUP_KEY \
  -in "$WORK/backup.tgz" -out "$WORK/backup.enc"
SIZE=$(stat -c %s "$WORK/backup.enc")
if [ "$SIZE" -gt $((1800 * 1024 * 1024)) ]; then
  echo "::error::Бэкап слишком большой ($((SIZE / 1048576)) МБ). Удалите лишние файлы из песочниц." >&2
  exit 1
fi
cd "$WORK/repo"
split -b 90m -d -a 3 "$WORK/backup.enc" backup.enc.part-
sha256sum backup.enc.part-* > SHA256SUMS
cat > README.md <<EOF
# Бэкап Агент-чата

Зашифрованный снимок (AES-256, ключ — секрет BACKUP_KEY). Не редактируйте вручную.

- Создан: $(date -u +%Y-%m-%dT%H:%M:%SZ)
- Запуск: ${GITHUB_RUN_ID:-local}
- Размер: $((SIZE / 1024)) КБ
EOF

# 4. Ветка из одного коммита: история не растёт.
git init -q -b "$BRANCH"
git config user.name "agent-chat-backup"
git config user.email "agent-chat-backup@users.noreply.github.com"
git add -A
git commit -q -m "backup $(date -u +%Y-%m-%dT%H:%M:%SZ)"
for i in 1 2 3 4; do
  if git push -q --force "${BACKUP_REMOTE:-https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git}" "HEAD:refs/heads/$BRANCH" 2>/dev/null; then
    echo "[backup] сохранено: $((SIZE / 1024)) КБ"
    exit 0
  fi
  sleep $((i * 5))
done
echo "::error::Не удалось отправить бэкап" >&2
exit 1
