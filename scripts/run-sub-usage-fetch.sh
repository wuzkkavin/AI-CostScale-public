#!/bin/bash
# 抓訂閱剩餘額度（經橋接的 /usage）
set -e
cd /opt/costscale
# 讀 .env 的一個設定。直接問 docker compose 讀到什麼，export、引號、行尾註解都不會讀錯；
# 太舊的版本沒有 --environment，才自己找那一行。先 unset，免得拿到這台主機同名的環境變數。
env_get() {
    local all
    if all=$(unset "$1"; docker compose config --environment 2>/dev/null </dev/null); then
        printf '%s\n' "$all" | sed -n "s/^$1=//p" | tail -n 1
    else
        grep "^$1=" .env | tail -n 1 | cut -d= -f2- | tr -d '\r"' || true
    fi
}
DB_PASSWORD=$(env_get DB_PASSWORD)
BRIDGE_TOKEN=$(env_get BRIDGE_TOKEN)
docker run --rm \
  --network costscale_default \
  -v /opt/costscale/scripts:/scripts:ro \
  -e DATABASE_URL="postgresql://costscale:${DB_PASSWORD}@db:5432/costscale" \
  -e BRIDGE_URL="http://10.87.213.1:8788" \
  -e BRIDGE_TOKEN="${BRIDGE_TOKEN}" \
  python:3.12-slim \
  sh -c "pip install --quiet 'psycopg[binary]' && python /scripts/fetch-sub-usage.py"
