#!/usr/bin/env bash
# Открывает публичный HTTPS-адрес для локального порта чата.
# 1) Cloudflare Tunnel со своим доменом (CLOUDFLARE_TUNNEL_TOKEN) — постоянный адрес.
# 2) Временный туннель trycloudflare.com (с повторами: сервис бывает перегружен, 429).
# 3) Запасной вариант: localhost.run через SSH.
# Пишет в $GITHUB_ENV: TUNNEL_URL, TUNNEL_KIND, TRUSTED_PROXY_HEADER, а PID — в /tmp/tunnel.pid.
set -uo pipefail
PORT="${PORT:-3000}"
LOG=/tmp/tunnel.log
: > "$LOG"

emit() {
  echo "TUNNEL_URL=$1" >> "$GITHUB_ENV"
  echo "TUNNEL_KIND=$2" >> "$GITHUB_ENV"
  echo "TRUSTED_PROXY_HEADER=$3" >> "$GITHUB_ENV"
  echo "[tunnel] $2: $1"
  exit 0
}

get_cloudflared() {
  [ -x /tmp/cloudflared ] && return 0
  curl -fsSL --retry 3 -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    && chmod +x /tmp/cloudflared
}

# 1. Постоянный туннель
if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ] && get_cloudflared; then
  TUNNEL_TOKEN="$CLOUDFLARE_TUNNEL_TOKEN" nohup /tmp/cloudflared tunnel --no-autoupdate run >> "$LOG" 2>&1 &
  echo $! > /tmp/tunnel.pid
  sleep 8
  if kill -0 "$(cat /tmp/tunnel.pid)" 2>/dev/null; then
    emit "${CHAT_PUBLIC_URL:-адрес, настроенный в Cloudflare}" cloudflare-named cf-connecting-ip
  fi
  echo "[tunnel] постоянный туннель не запустился, пробую временный"
fi

# 2. Временный туннель Cloudflare
if [ "${TUNNEL_SKIP_CLOUDFLARE:-}" != "1" ] && get_cloudflared; then
  for attempt in 1 2 3 4; do
    nohup /tmp/cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" > /tmp/cf.log 2>&1 &
    PID=$!
    for i in $(seq 1 40); do
      URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/cf.log | head -1)
      [ -n "$URL" ] && break
      kill -0 $PID 2>/dev/null || break
      sleep 1
    done
    cat /tmp/cf.log >> "$LOG"
    if [ -n "${URL:-}" ]; then
      echo $PID > /tmp/tunnel.pid
      emit "$URL" trycloudflare cf-connecting-ip
    fi
    kill $PID 2>/dev/null
    echo "[tunnel] trycloudflare: попытка $attempt не удалась ($(grep -oE 'status [0-9]+' /tmp/cf.log | head -1))"
    sleep $((attempt * 15))
  done
fi

# 3. localhost.run (SSH)
mkdir -p ~/.ssh
[ -f ~/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519
for attempt in 1 2 3; do
  nohup ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
    -R "80:127.0.0.1:$PORT" nokey@localhost.run > /tmp/lhr.log 2>&1 &
  PID=$!
  for i in $(seq 1 40); do
    URL=$(grep -oE 'https://[a-z0-9]+\.lhr\.life' /tmp/lhr.log | head -1)
    [ -n "$URL" ] && break
    kill -0 $PID 2>/dev/null || break
    sleep 1
  done
  cat /tmp/lhr.log >> "$LOG"
  if [ -n "${URL:-}" ]; then
    echo $PID > /tmp/tunnel.pid
    emit "$URL" localhost.run x-forwarded-for
  fi
  kill $PID 2>/dev/null
  sleep $((attempt * 10))
done

echo "::error::Не удалось открыть ни один туннель"
cat "$LOG"
exit 1
