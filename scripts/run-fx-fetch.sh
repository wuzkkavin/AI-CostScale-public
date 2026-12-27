#!/bin/bash
# 在一次性 python 容器裡抓匯率並凍結當日訂閱扣款
# （VPS 沒有 pip，沿用 run-gcp-fetch.sh 的做法）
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
docker run --rm \
  --network costscale_default \
  -v /opt/costscale/scripts:/scripts:ro \
  -e DATABASE_URL="postgresql://costscale:${DB_PASSWORD}@db:5432/costscale" \
  python:3.12-slim \
  sh -c "pip install --quiet 'psycopg[binary]' && python /scripts/fetch-fx.py"
