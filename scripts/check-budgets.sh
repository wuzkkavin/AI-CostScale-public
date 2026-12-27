#!/usr/bin/env bash
# 預算檢查。由 cron 每小時呼叫，超標或接近上限時寫入告警並寄信。
# 有資料讀不到或寫不進去時記錄原因並以 1 結束；cron 下一個小時照常再跑，不會因此停掉。
# token 從 .env 讀，不寫進 crontab——crontab 任何登入者都看得到。
set -euo pipefail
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

TOKEN=$(env_get ALERT_CRON_TOKEN)
if [ -z "$TOKEN" ]; then
    echo "$(date '+%F %T') 未設定 ALERT_CRON_TOKEN，略過"
    exit 0
fi

BASE=$(setting PUBLIC_DASHBOARD_URL)
[ -n "$BASE" ] || BASE=$(setting AUTH_URL)
if [ -z "$BASE" ]; then
    echo "$(date '+%F %T') 不知道儀表板網址，這次沒有檢查。請在 .env 填 PUBLIC_DASHBOARD_URL"
    exit 1
fi

RESP=$(curl -s -m 60 -w '\n%{http_code}' -X POST \
    -H "Authorization: Bearer $TOKEN" \
    "${BASE%/}/api/budgets/check") || {
    RC=$?
    echo "$(date '+%F %T') 連不到儀表板，這次沒有檢查（curl 結束碼 $RC）"
    exit "$RC"
}
CODE=$(printf '%s' "$RESP" | tail -1)
BODY=$(printf '%s' "$RESP" | sed '$d')

if [ "$CODE" != "200" ]; then
    echo "$(date '+%F %T') HTTP $CODE  $BODY"
    exit 1
fi

# 找不到 "failed":0 也算失敗：200 但內容不是檢查結果時，不能當成一切正常。
if [[ "$BODY" != *'"failed":0,'* && "$BODY" != *'"failed":0}'* ]]; then
    echo "$(date '+%F %T') 有項目沒有檢查成功  $BODY"
    exit 1
fi

# 其餘只在有發出通知（預算、贈金、單日暴增）時記錄，避免每小時一行把 log 灌爆。
if [[ "$BODY" == *'"newlyFired":0,'* && "$BODY" == *'"creditFired":[]'* && "$BODY" == *'"spikeFired":[]'* ]]; then
    exit 0
fi
echo "$(date '+%F %T') $BODY"
