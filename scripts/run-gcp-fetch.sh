#!/bin/bash
# 在一次性 python 容器裡執行 GCP 用量抓取（VPS 本身沒有 pip，避免污染主機環境）
set -e
cd "$(dirname "$0")/.."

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

# 讀一個設定：先看 .env，沒有就問執行中的儀表板容器（docker-compose.vps.yml 給的值只有它知道）。
setting() {
    local v cid
    v=$(env_get "$1")
    if [ -z "$v" ]; then
        cid=$(docker ps -q --filter "label=com.docker.compose.project.working_dir=$(pwd)" \
            --filter "label=com.docker.compose.service=dashboard" 2>/dev/null </dev/null | head -n 1 || true)
        if [ -n "$cid" ]; then v=$(docker exec "$cid" printenv "$1" 2>/dev/null </dev/null | tr -d '\r' || true); fi
    fi
    printf '%s' "$v"
}

GCP_PROJECT=$(setting GCP_PROJECT)
if [ -z "$GCP_PROJECT" ]; then
    echo "$(date '+%F %T') 不知道要抓哪個 GCP 專案，這次沒有抓。請在 .env 填 GCP_PROJECT" >&2
    exit 1
fi
# 服務帳戶憑證檔。放在別的地方時，在 .env 加一行 GCP_SA_FILE=完整路徑
SA_FILE=$(setting GCP_SA_FILE)
SA_FILE=${SA_FILE:-/root/vertex-sa.json}
DB_PASSWORD=$(env_get DB_PASSWORD)
LLM_KEY=$(env_get LITELLM_MASTER_KEY)
docker run --rm \
  --network costscale_default \
  -v "$(pwd)/scripts:/scripts:ro" \
  -v "$SA_FILE:/sa.json:ro" \
  -e GOOGLE_APPLICATION_CREDENTIALS=/sa.json \
  -e GCP_PROJECT="$GCP_PROJECT" \
  -e GCP_FETCH_DAYS=${GCP_FETCH_DAYS:-7} \
  -e DATABASE_URL="postgresql://costscale:${DB_PASSWORD}@db:5432/costscale" \
  -e LITELLM_BASE_URL="http://litellm:4000" \
  -e LITELLM_MASTER_KEY="${LLM_KEY}" \
  python:3.12-slim \
  sh -c "pip install --quiet cryptography 'psycopg[binary]' && python /scripts/fetch-gcp-usage.py"
