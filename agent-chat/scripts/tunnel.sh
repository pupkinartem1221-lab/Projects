#!/usr/bin/env bash
# Открывает публичный HTTPS-адрес для локального порта сервера.
# 1) Cloudflare Tunnel со своим доменом (CLOUDFLARE_TUNNEL_TOKEN) — постоянный адрес.
# 2) Временный туннель trycloudflare.com и запасной localhost.run (SSH) — попеременно:
#    trycloudflare часто отвечает 429 (перегружен), поэтому не ждём его долго.
# Пишет в $GITHUB_ENV: TUNNEL_URL, TUNNEL_KIND, TRUSTED_PROXY_HEADER, а PID — в /tmp/tunnel.pid.
set -uo pipefail
PORT="${PORT:-3000}"
LOG=/tmp/tunnel.log
: > "$LOG"
# localhost.run выдаёт адреса вида https://abc123.lhr.life и https://abc123.app.lhr.life (новый формат).
LHR_RE='https://[a-z0-9][a-z0-9.-]*\.lhr\.life'
CF_RE='https://[a-z0-9-]+\.trycloudflare\.com'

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

try_cloudflare() {
  [ "${TUNNEL_SKIP_CLOUDFLARE:-}" = "1" ] && return 1
  get_cloudflared || return 1
  nohup /tmp/cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" > /tmp/cf.log 2>&1 &
  local pid=$! url=""
  for _ in $(seq 1 40); do
    url=$(grep -oE "$CF_RE" /tmp/cf.log | head -1)
    [ -n "$url" ] && break
    kill -0 $pid 2>/dev/null || break
    sleep 1
  done
  cat /tmp/cf.log >> "$LOG"
  if [ -n "$url" ]; then
    echo $pid > /tmp/tunnel.pid
    emit "$url" trycloudflare cf-connecting-ip
  fi
  kill $pid 2>/dev/null
  echo "[tunnel] trycloudflare не удался ($(grep -oE 'status [0-9]+' /tmp/cf.log | head -1))"
  return 1
}

try_lhr() {
  mkdir -p ~/.ssh
  [ -f ~/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519
  # Лог не очищаем при работе: если localhost.run сменит адрес, монитор найдёт новый в /tmp/lhr.log.
  nohup ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
    -R "80:127.0.0.1:$PORT" nokey@localhost.run > /tmp/lhr.log 2>&1 &
  local pid=$! url=""
  for _ in $(seq 1 40); do
    url=$(grep -oE "$LHR_RE" /tmp/lhr.log | grep -v 'admin\.' | tail -1)
    [ -n "$url" ] && break
    kill -0 $pid 2>/dev/null || break
    sleep 1
  done
  cat /tmp/lhr.log >> "$LOG"
  if [ -n "$url" ]; then
    echo $pid > /tmp/tunnel.pid
    emit "$url" localhost.run x-forwarded-for
  fi
  kill $pid 2>/dev/null
  echo "[tunnel] localhost.run не удался"
  return 1
}

# 2. Попеременно: Cloudflare, localhost.run, с растущей паузой.
for round in 1 2 3 4; do
  try_cloudflare
  try_lhr
  sleep $((round * 10))
done

echo "::error::Не удалось открыть ни один туннель"
cat "$LOG"
exit 1
