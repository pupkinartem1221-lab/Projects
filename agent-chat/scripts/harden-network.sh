#!/usr/bin/env bash
# Сетевая изоляция песочниц (запускать от root или через sudo).
# Песочницам разрешён интернет, но запрещены:
#   - облачные метаданные (169.254.169.254 и т.п.) — там могут быть токены машины;
#   - частные сети (10/8, 172.16/12, 192.168/16, 100.64/10) — локальная сеть, другие сервисы;
#   - сам хост (в том числе порт чата), кроме уже установленных соединений.
set -euo pipefail
NET="${SANDBOX_NETWORK:-agentchat-sandbox}"

if ! docker network inspect "$NET" >/dev/null 2>&1; then
  docker network create --driver bridge \
    --opt com.docker.network.bridge.enable_icc=false \
    --label agentchat.sandbox=1 "$NET" >/dev/null
fi
SUBNET="$(docker network inspect "$NET" -f '{{(index .IPAM.Config 0).Subnet}}')"
echo "[harden] сеть песочниц: $NET ($SUBNET)"

iptables -N DOCKER-USER 2>/dev/null || true
# Удалим старые правила этого скрипта (идемпотентность).
while iptables -D DOCKER-USER -s "$SUBNET" -m comment --comment agentchat -j DROP 2>/dev/null; do :; done
for dst in 169.254.0.0/16 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do
  while iptables -D DOCKER-USER -s "$SUBNET" -d "$dst" -m comment --comment agentchat -j DROP 2>/dev/null; do :; done
  iptables -I DOCKER-USER -s "$SUBNET" -d "$dst" -m comment --comment agentchat -j DROP
done
# Ответы на уже установленные соединения (например, DNS через шлюз Docker) пропускаем.
while iptables -D DOCKER-USER -s "$SUBNET" -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment agentchat -j RETURN 2>/dev/null; do :; done
iptables -I DOCKER-USER -s "$SUBNET" -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment agentchat -j RETURN

# Доступ к самому хосту из песочниц (цепочка INPUT): только DNS.
while iptables -D INPUT -s "$SUBNET" -m comment --comment agentchat -j DROP 2>/dev/null; do :; done
while iptables -D INPUT -s "$SUBNET" -p udp --dport 53 -m comment --comment agentchat -j ACCEPT 2>/dev/null; do :; done
while iptables -D INPUT -s "$SUBNET" -p tcp --dport 53 -m comment --comment agentchat -j ACCEPT 2>/dev/null; do :; done
iptables -I INPUT -s "$SUBNET" -m comment --comment agentchat -j DROP
iptables -I INPUT -s "$SUBNET" -p tcp --dport 53 -m comment --comment agentchat -j ACCEPT
iptables -I INPUT -s "$SUBNET" -p udp --dport 53 -m comment --comment agentchat -j ACCEPT
echo "[harden] правила применены"
