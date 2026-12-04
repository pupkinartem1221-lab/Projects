#!/usr/bin/env bash
# Сообщает адрес чата: отчёт запуска (Summary), аннотация и, если настроено, Telegram.
set -uo pipefail
URL="${1:?url}"
UNTIL=$(date -u -d "@${SHUTDOWN_AT:-$(date +%s)}" '+%H:%M UTC')
{
  echo "## 🟢 Агент-чат запущен"
  echo ""
  echo "**Адрес:** $URL"
  echo ""
  echo "Работает до $UNTIL, затем перезапустится сам (данные сохранятся)."
} >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
echo "::notice title=Агент-чат::$URL"
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
  curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=Агент-чат: $URL (до $UNTIL)" >/dev/null || echo "Telegram: не удалось отправить"
fi
