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
# Публикуем адрес как Deployment: он сразу виден на главной странице репозитория
# (Environments → agent-chat → View deployment) и через API, даже пока запуск идёт.
if [ -n "${GITHUB_TOKEN:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
  API="https://api.github.com/repos/${GITHUB_REPOSITORY}"
  H=(-H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json")
  DEP=$(curl -fsS -X POST "${H[@]}" "$API/deployments" \
    -d "{\"ref\":\"${GITHUB_SHA}\",\"environment\":\"agent-chat\",\"auto_merge\":false,\"required_contexts\":[],\"description\":\"до $UNTIL\"}" \
    | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))' 2>/dev/null)
  if [ -n "$DEP" ]; then
    curl -fsS -X POST "${H[@]}" "$API/deployments/$DEP/statuses" \
      -d "{\"state\":\"success\",\"environment_url\":\"$URL\",\"log_url\":\"${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}\",\"description\":\"до $UNTIL\",\"auto_inactive\":true}" >/dev/null \
      && echo "Адрес опубликован в Deployments" || echo "Deployments: не удалось обновить статус"
  else
    echo "Deployments: не удалось создать"
  fi
  # И как статус коммита: ссылка «Details» рядом с коммитом ведёт прямо в чат.
  curl -fsS -X POST "${H[@]}" "$API/statuses/${GITHUB_SHA}" \
    -d "{\"state\":\"success\",\"context\":\"agent-chat\",\"target_url\":\"$URL\",\"description\":\"Чат работает до $UNTIL\"}" >/dev/null \
    || echo "Statuses: не удалось обновить"
fi
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
  curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=Агент-чат: $URL (до $UNTIL)" >/dev/null || echo "Telegram: не удалось отправить"
fi
