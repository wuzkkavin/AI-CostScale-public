#!/usr/bin/env bash
# AI CostScale 資料庫更新工具。在安裝 AI CostScale 的那台主機上執行。
#
#   bash scripts/migrate.sh status            看每一支更新有沒有套用（只讀，不改任何東西）
#   bash scripts/migrate.sh up [--yes]        套用還沒套用的更新
#   bash scripts/migrate.sh baseline          只補寫紀錄：依資料庫現況判斷哪些早已套用
#   bash scripts/migrate.sh apply <檔名>      人工指定套用某一支（用在「無法判斷」）
#                                             已套用過的會拒絕；要重跑得另外加 --rerun
#   bash scripts/migrate.sh mark <檔名>       人工指定某一支「早已套用」，只寫紀錄
#
# 電腦上沒有 bash（Windows 的本機安裝模式）時，可以複製進資料庫容器裡執行，下面兩行 PowerShell 也能用：
#   docker compose cp scripts/migrate.sh db:/tmp/migrate.sh
#   docker compose exec db bash /tmp/migrate.sh up
#
# 環境變數（都有預設值，一般不用設）：
#   COSTSCALE_DB_CONTAINER  資料庫容器名稱（預設：docker-compose.yml 的 db 服務）
#   COSTSCALE_DB_USER       資料庫使用者（預設 costscale）
#   COSTSCALE_DB_NAME       資料庫名稱（預設 costscale）
#   MIGRATIONS_DIR          更新檔資料夾（預設 db/init，測試用）
#
# 給維護者：db/init 每新增一支檔，要在下面的 probe() 補一條「怎麼看出它套用過」（npm test 會檢查）。
# 沒有紀錄的資料庫（全新安裝、舊版安裝）全靠這份清單判斷，漏寫會顯示「無法判斷」。
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MIG_DIR="${MIGRATIONS_DIR:-$ROOT_DIR/db/init}"
DB_USER="${COSTSCALE_DB_USER:-costscale}"
DB_NAME="${COSTSCALE_DB_NAME:-costscale}"
CONTAINER="${COSTSCALE_DB_CONTAINER:-}"
TABLE_FILE="$ROOT_DIR/db/init/36-schema-migrations.sql"
ASSUME_YES=0
RERUN=0

# 在資料庫容器裡執行：直接連本機的資料庫，更新檔用容器掛進來的那一份
INSIDE=0
SELF="bash scripts/migrate.sh"
if [ -d /docker-entrypoint-initdb.d ] && ! command -v docker >/dev/null 2>&1; then
  INSIDE=1
  SELF="docker compose exec db bash /tmp/migrate.sh"
  MIG_DIR="${MIGRATIONS_DIR:-/docker-entrypoint-initdb.d}"
  TABLE_FILE="/docker-entrypoint-initdb.d/36-schema-migrations.sql"
  CONTAINER="目前這一個"
fi

die() { echo "錯誤：$*" >&2; exit 1; }

usage() {
  echo "用法：$SELF status | up [--yes] | baseline | apply <檔名> [--rerun] | mark <檔名>"
}

# ---------------- 每一支更新的判斷條件 ----------------
# 每個條件都只查系統目錄，表不存在也不會出錯。
# 下面的小函式把條件直接加進 PROBES，不開子行程（Windows 的 Git Bash 開子行程很慢）。
T() { local n; for n in "$@"; do PROBES+=("to_regclass('costscale.$n') IS NOT NULL"); done; }   # 資料表或索引存在
NT() { local n; for n in "$@"; do PROBES+=("to_regclass('costscale.$n') IS NULL"); done; }      # 資料表不存在
C() { local t="$1" n; shift; for n in "$@"; do # 欄位存在：表 欄位...
  PROBES+=("EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='costscale' AND table_name='$t' AND column_name='$n')"); done; }
CX() { # 欄位存在而且符合附加條件：表 欄位 條件
  PROBES+=("EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='costscale' AND table_name='$1' AND column_name='$2' AND $3)"); }
K() { local t="$1" n; shift; for n in "$@"; do # 限制條件存在：表 名稱...
  PROBES+=("EXISTS (SELECT 1 FROM pg_constraint WHERE conname='$n' AND conrelid=to_regclass('costscale.$t'))"); done; }
SQL() { PROBES+=("$1"); }

# 依檔名把條件放進 PROBES。沒有列到的檔名是空清單。
probe() {
  PROBES=()
  case "$1" in
    01-costscale-schema.sql) T apps subscriptions otel_usage budgets settings otel_usage_received_idx ;;
    02-gcp-usage.sql) T gcp_usage idx_gcp_usage_day ;;
    03-gcp-usage-cost.sql) C gcp_usage input_tokens output_tokens est_cost ;;
    04-budgets.sql)
      C budgets label include_gcp enabled created_at updated_at
      T budgets_one_global budgets_one_per_app budget_alerts budget_alerts_fired_idx
      K budgets budgets_scope_app_id_ck budgets_monthly_limit_ck ;;
    05-budget-alerts-pct-width.sql) CX budget_alerts pct 'numeric_precision=12' ;;
    06-two-stage-alerts-and-yearly-subs.sql)
      C budgets warn_pct critical_pct
      C subscriptions fee billing_cycle billing_month
      K budgets budgets_pct_ck
      K budget_alerts budget_alerts_level_ck
      K subscriptions subscriptions_cycle_ck ;;
    07-fix-billing-month-null-check.sql) SQL "EXISTS (SELECT 1 FROM pg_constraint WHERE conname='subscriptions_billing_month_ck' AND conrelid=to_regclass('costscale.subscriptions') AND pg_get_constraintdef(oid) ILIKE '%billing_month IS NOT NULL%')" ;;
    08-quota-tracking.sql) SQL "true" ;;   # 只有註解，沒有任何改動
    09-quota-pools.sql) T quota_pools quota_pools_enabled_idx ;;
    10-app-subscriptions-and-reminders.sql) T app_subscriptions; C apps sub_note review_at acl_synced_at acl_error ;;
    11-billing-daily.sql) T billing_daily idx_billing_daily_day idx_billing_daily_client billing_export_state ;;
    12-fx-rates.sql) T fx_rates subscription_charges idx_sub_charges_date ;;
    13-sub-usage.sql) T sub_usage ;;
    14-board-mapping.sql) C apps board_project_name billing_client_id; T idx_apps_billing_client ;;
    15-billing-client-ids.sql) C apps billing_client_ids; T idx_apps_billing_clients ;;
    16-board.sql) T board_cards board_overrides board_activity idx_board_cards_status ;;
    17-board-github.sql) T board_github ;;
    18-drop-legacy-quota.sql) NT quota_counters quota_rules upstream_keys ;;
    19-sub-usage-history.sql) T sub_usage_history idx_sub_usage_history_lookup ;;
    20-cli-session-usage.sql) T cli_session_usage cli_session_usage_last_event_idx ;;
    21-billing-usage-amount.sql) C billing_daily usage_amount usage_unit ;;
    22-board-cards-last-pushed.sql) C board_cards last_pushed_at; T idx_board_cards_last_pushed ;;
    23-subscription-charges-reconcile.sql)
      C subscription_charges actual_twd reconciled_at
      K subscription_charges subscription_charges_actual_twd_check ;;
    24-app-retired-vkeys.sql) C apps retired_vkey_ids ;;
    25-app-vertex-passthrough.sql) C apps vertex_passthrough ;;
    26-cli-cache-write-1h.sql) C cli_session_usage cache_write_1h_tokens ;;
    27-app-hard-limit.sql) C apps hard_limit_usd ;;
    27-manual-subscription-charges.sql)
      C subscription_charges source note
      K subscription_charges subscription_charges_source_check
      T subscription_charges_auto_uniq
      SQL "NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='subscription_charges_sub_id_charged_on_key' AND conrelid=to_regclass('costscale.subscription_charges'))" ;;
    28-billing-usage-amount-widen.sql) CX billing_daily usage_amount 'numeric_precision IS NULL' ;;
    29-subscription-charge-plan.sql) C subscription_charges plan ;;
    30-subscription-tax.sql)
      C subscriptions tax_pct
      C subscription_charges tax_pct
      K subscriptions subscriptions_tax_pct_check
      K subscription_charges subscription_charges_tax_pct_check ;;
    31-subscription-review-date.sql) C subscriptions review_at ;;
    32-subscription-overseas.sql) C subscriptions overseas ;;
    33-actual-twd-definition.sql) SQL "EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('costscale.subscription_charges') AND attname='actual_twd' AND col_description(attrelid, attnum) LIKE '%總額%')" ;;
    34-credit-pools.sql) T credit_pools credit_pool_grants idx_credit_pool_grants_pool; C credit_pools gcp_project ;;
    35-spike-alerts.sql) T spike_alerts idx_spike_alerts_day ;;
    36-schema-migrations.sql) T schema_migrations ;;
  esac
}

# ---------------- 連資料庫 ----------------
find_container() {
  [ "$INSIDE" = 0 ] || return 0
  command -v docker >/dev/null 2>&1 || die "這台電腦找不到 docker 指令。請確認你是在安裝 AI CostScale 的那台主機上執行。"
  if [ -z "$CONTAINER" ]; then
    CONTAINER="$(cd "$ROOT_DIR" && docker compose ps --format '{{.Name}}' db </dev/null 2>/dev/null | head -n 1 | tr -d '\r')" || true
    [ -n "$CONTAINER" ] || die "找不到正在執行的資料庫容器。請先啟動：docker compose start db
（全新安裝、還沒建立過容器時才用 docker compose up -d db。
有疊 docker-compose.vps.yml 的主機不要直接用 up，會用錯的設定重建資料庫容器。
容器名稱不同時，可以在指令前面加 COSTSCALE_DB_CONTAINER=容器名稱）"
  fi
}

# 標準輸入餵什麼就執行什麼。
psql_stdin() {
  if [ "$INSIDE" = 1 ]; then
    PGCLIENTENCODING=UTF8 PGOPTIONS='-c client_min_messages=warning' \
      psql -X -q -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -At -F '|' "$@" -f -
    return
  fi
  docker exec -i -e PGCLIENTENCODING=UTF8 -e PGOPTIONS='-c client_min_messages=warning' "$CONTAINER" \
    psql -X -q -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -At -F '|' "$@" -f -
}
connect_fail() {
  die "連不上資料庫「$DB_NAME」（使用的容器：$CONTAINER）。上面那行是原因。
請確認容器正在執行。如果你有設定 COSTSCALE_DB_CONTAINER，檢查名稱有沒有打錯（docker ps 可以看到正確名稱）。"
}

# ---------------- 鎖：同一時間只能有一個升級 ----------------
# 開一條整段都不關的連線持有 advisory lock；腳本結束（含中斷）連線就關閉，鎖自動放開。
LOCK_FILE=""
HASH_DIR=""
cleanup() {
  release_lock
  [ -z "$HASH_DIR" ] || rm -rf "$HASH_DIR"
}
trap cleanup EXIT

wait_lock_line() { # 等鎖連線的輸出裡出現指定文字（或任何一行）
  local i line
  for ((i = 0; i < 300; i++)); do
    while read -r line; do
      line="${line%$'\r'}"
      if [ -z "$1" ] || [ "$line" = "$1" ]; then LOCK_LINE="$line"; return 0; fi
    done < "$LOCK_FILE"
    sleep 0.1
  done
  return 1
}

acquire_lock() {
  LOCK_FILE="$(mktemp)"
  exec 9> >({ psql_stdin || true; echo gone; } > "$LOCK_FILE")
  printf '%s\n' "SELECT CASE WHEN pg_try_advisory_lock(hashtext('costscale.migrate')) THEN 'locked' ELSE 'busy' END;" >&9 2>/dev/null || true
  LOCK_LINE=""
  wait_lock_line "" || connect_fail
  case "$LOCK_LINE" in
    locked) ;;
    busy) echo "另一個升級正在進行，這次沒有做任何改動。請等它結束後再試。"; exit 3 ;;
    *) connect_fail ;;
  esac
}

release_lock() {
  [ -n "$LOCK_FILE" ] || return 0
  exec 9>&- || true
  wait_lock_line gone || true      # 等連線真的關掉，下一個指令才不會被自己擋住
  rm -f "$LOCK_FILE"
  LOCK_FILE=""
}

# 一次算完所有更新檔的雜湊。先去掉 CR，Windows 與 Linux 的換行不同不算改過。
HASHES=()     # 與 FILES 同順序
hash_files() {
  local line
  HASH_DIR="$(mktemp -d)"
  awk -v out="$HASH_DIR" 'FNR == 1 { if (f) close(f); n = FILENAME; sub(/.*\//, "", n); f = out "/" n }
    { sub(/\r$/, ""); print > f }' "$MIG_DIR"/*.sql
  HASHES=()
  while read -r line _; do HASHES+=("$line"); done < <(
    cd "$HASH_DIR" || exit 1
    if command -v sha256sum >/dev/null 2>&1; then sha256sum -- "${FILES[@]}"; else shasum -a 256 -- "${FILES[@]}"; fi
  )
  [ "${#HASHES[@]}" -eq "${#FILES[@]}" ] || die "計算更新檔的雜湊失敗。"
}

# ---------------- 判斷目前狀態 ----------------
FILES=()      # 更新檔名，依順序
STATES=()     # applied | byprobe | pending | unknown | changed
RECORD_COUNT=0
N_APPLIED=0 N_BYPROBE=0 N_PENDING=0 N_UNKNOWN=0 N_CHANGED=0

evaluate() {
  [ -d "$MIG_DIR" ] || die "找不到更新檔資料夾：$MIG_DIR"
  local f name i sql="" p expr out has_app="" has_warn=""
  FILES=(); STATES=()
  for f in "$MIG_DIR"/*.sql; do
    [ -e "$f" ] || die "更新檔資料夾裡沒有任何 .sql：$MIG_DIR"
    name="${f##*/}"
    [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || die "更新檔檔名只能用英數字、點、底線、減號：$name"
    FILES+=("$name")
    probe "$name"
    [ "${#PROBES[@]}" -gt 0 ] || continue
    expr="0"
    for p in "${PROBES[@]}"; do expr="$expr + ($p)::int"; done
    sql="${sql}SELECT 'P', '$name', $expr, ${#PROBES[@]};"$'\n'
  done
  hash_files

  # 一次連線問完：資料庫概況、既有紀錄、每一支的結構判斷
  local ask
  ask="SELECT 'H', (to_regclass('costscale.apps') IS NOT NULL)::int, (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='costscale' AND table_name='budgets' AND column_name='warn_pct'))::int;"$'\n'
  ask+="SELECT to_regclass('costscale.schema_migrations') IS NOT NULL AS has_table \\gset"$'\n'
  ask+='\if :has_table'$'\n'
  ask+="SELECT 'R', filename, checksum FROM costscale.schema_migrations;"$'\n'
  ask+='\endif'$'\n'
  out="$(psql_stdin <<<"$ask$sql")" || connect_fail
  out="${out//$'\r'/}"

  # 把查詢結果對到檔名上（全部用 bash 內建功能比對）
  local rec_name=() rec_hash=() res_name=() res_hit=() res_total=() tag a b c
  while IFS='|' read -r tag a b c; do
    case "$tag" in
      H) has_app="$a"; has_warn="$b" ;;
      R) rec_name+=("$a"); rec_hash+=("$b") ;;
      P) res_name+=("$a"); res_hit+=("$b"); res_total+=("$c") ;;
    esac
  done <<<"$out"
  RECORD_COUNT="${#rec_name[@]}"

  local j hash hit total state
  N_APPLIED=0 N_BYPROBE=0 N_PENDING=0 N_UNKNOWN=0 N_CHANGED=0
  for i in "${!FILES[@]}"; do
    name="${FILES[$i]}"
    hash="" hit="" total=""
    for ((j = 0; j < RECORD_COUNT; j++)); do
      if [ "${rec_name[$j]}" = "$name" ]; then hash="${rec_hash[$j]}"; break; fi
    done
    for ((j = 0; j < ${#res_name[@]}; j++)); do
      if [ "${res_name[$j]}" = "$name" ]; then hit="${res_hit[$j]}"; total="${res_total[$j]}"; break; fi
    done
    if [ -n "$hash" ]; then
      if [ "$hash" = "${HASHES[$i]}" ]; then state=applied; else state=changed; fi
    elif [ "$has_app" != 1 ]; then
      state=pending                      # 空的資料庫
    elif [ -z "$hit" ]; then
      # 沒有判斷條件：有紀錄的資料庫代表它是新版帶來的；沒紀錄就無從得知
      if [ "$RECORD_COUNT" -gt 0 ]; then state=pending; else state=unknown; fi
    elif [ "$hit" = "$total" ]; then
      state=byprobe
    else
      state=pending                      # 多數檔案可以重複執行，重跑無害
      # 下面兩支不能隨便重跑
      case "$name" in
        04-budgets.sql) if [ "$has_warn" = 1 ]; then state=unknown; fi ;;   # 欄位已被 06 改名，重跑會失敗
        15-billing-client-ids.sql) if [ "$hit" -gt 0 ]; then state=unknown; fi ;;  # 重跑會把清掉的舊標籤填回去
      esac
    fi
    STATES+=("$state")
    case "$state" in
      applied) N_APPLIED=$((N_APPLIED + 1)) ;;
      byprobe) N_BYPROBE=$((N_BYPROBE + 1)) ;;
      pending) N_PENDING=$((N_PENDING + 1)) ;;
      unknown) N_UNKNOWN=$((N_UNKNOWN + 1)) ;;
      changed) N_CHANGED=$((N_CHANGED + 1)) ;;
    esac
  done
}

print_states() {
  local i label
  for i in "${!FILES[@]}"; do
    case "${STATES[$i]}" in
      applied) label="已套用  " ;;
      byprobe) label="已套用  " ;;
      pending) label="未套用  " ;;
      unknown) label="無法判斷" ;;
      changed) label="內容不同" ;;
    esac
    echo "  $label  ${FILES[$i]}"
  done
}

print_summary() {
  echo "合計 ${#FILES[@]} 支：已套用 $((N_APPLIED + N_BYPROBE))、未套用 $N_PENDING、無法判斷 $N_UNKNOWN、內容與當時不同 $N_CHANGED"
  if [ "$N_BYPROBE" -gt 0 ]; then
    echo "（其中 $N_BYPROBE 支還沒寫進紀錄，是依資料庫現在的結構判斷的。）"
  fi
  if [ "$N_CHANGED" -gt 0 ]; then
    echo "「內容與當時不同」：這支檔案在套用之後被改過。它不會自動重跑；如果你沒有改過檔案，請回報這個畫面。"
  fi
}

explain_unknown() {
  cat <<MSG

「無法判斷」代表資料庫只有這支更新的一部分，自動處理有弄壞資料的風險，所以這次什麼都沒有改。
處理方式：
  1. 把這個畫面完整複製下來，回報給提供你 AI CostScale 的人。
  2. 確認過之後，擇一執行（<檔名> 換成上面列出的檔名）：
       $SELF apply <檔名>    這支其實沒套用過，現在套用
       $SELF mark <檔名>     這支其實早就套用過，只寫紀錄（會要你再輸入一次檔名）
  3. 再執行一次 $SELF up
MSG
}

print_backup_hint() {
  local stamp
  stamp="$(date +%Y%m%d-%H%M)"
  echo
  echo "套用前請先備份。備份指令（整行複製，在同一個資料夾執行）："
  if [ "$INSIDE" = 1 ]; then   # PowerShell 的 > 會弄壞備份檔，所以先存在容器裡再複製出來
    echo "  docker compose exec db pg_dump -U $DB_USER -Fc -f /tmp/backup.dump $DB_NAME"
    echo "  docker compose cp db:/tmp/backup.dump costscale-backup-$stamp.dump"
  else
    echo "  docker exec $CONTAINER pg_dump -U $DB_USER -Fc $DB_NAME > costscale-backup-$stamp.dump"
  fi
  echo
}

confirm() {
  [ "$ASSUME_YES" = 1 ] && return 0
  local answer=""
  printf '%s 確定請輸入 yes 後按 Enter：' "$1"
  read -r answer || true
  echo
  [ "${answer%$'\r'}" = "yes" ]
}

# ---------------- 寫入 ----------------
record_sql() { # 檔名 雜湊 來源
  echo "INSERT INTO costscale.schema_migrations (filename, checksum, source) VALUES ('$1', '$2', '$3')"
  echo "ON CONFLICT (filename) DO UPDATE SET checksum = EXCLUDED.checksum, source = EXCLUDED.source, applied_at = now();"
}

# 建紀錄表，並補寫依結構判斷為已套用的那些（同一個交易）
prepare_sql() {
  local i
  echo "BEGIN;"
  echo "CREATE SCHEMA IF NOT EXISTS costscale;"   # 全空的資料庫還沒有這個結構
  tr -d '\r' < "$TABLE_FILE"
  printf '\n;\n'
  for i in "${!FILES[@]}"; do
    [ "${STATES[$i]}" = byprobe ] || continue
    record_sql "${FILES[$i]}" "${HASHES[$i]}" baseline
  done
  echo "COMMIT;"
}

write_records() { # [額外的 SQL]
  { prepare_sql; printf '%s\n' "${1:-}"; } | psql_stdin >/dev/null || die "寫入更新紀錄失敗。"
}

hash_of() { # 檔名
  local i
  for i in "${!FILES[@]}"; do
    if [ "${FILES[$i]}" = "$1" ]; then echo "${HASHES[$i]}"; return 0; fi
  done
  return 1
}

# 一支更新的完整內容。紀錄和內容放在同一個交易：要嘛兩個都成功，要嘛都沒發生
file_sql() { # 檔名
  local name="$1" file="$MIG_DIR/$1" wrap=1
  # 檔案自己控制交易、或含不能放在交易裡的指令時，不能再外包一層交易
  if grep -v '^[[:space:]]*--' "$file" | grep -qiE '^[[:space:]]*(begin|commit|rollback|start transaction)[[:space:]]*;|concurrently|^[[:space:]]*(vacuum|alter system|create database)'; then
    wrap=0
    echo "注意：$name 不能整支包成一個交易，失敗時可能留下一部分。" >&2
  fi
  printf '%s\n' "\\echo @@start $name"
  if [ "$wrap" = 1 ]; then
    echo "BEGIN;"
    echo "SELECT pg_advisory_xact_lock(hashtext('costscale.migrate.file'));"
  fi
  # 套用前再查一次紀錄，別人剛套過就略過（--rerun 明確要求重跑時除外）
  if [ "$RERUN" != 1 ]; then
    printf '%s\n' "SELECT EXISTS (SELECT 1 FROM costscale.schema_migrations WHERE filename = '$name') AS mig_done \\gset" \
      '\if :mig_done' "\\echo @@skip $name" '\else'
  fi
  tr -d '\r' < "$file"
  printf '\n;\n'
  record_sql "$name" "$(hash_of "$name")" applied
  if [ "$RERUN" != 1 ]; then printf '%s\n' '\endif'; fi
  if [ "$wrap" = 1 ]; then echo "COMMIT;"; fi
  echo "RESET ALL;"
  printf '%s\n' "\\echo @@done $name"
}

# 一次連線依序套用。遇到錯誤就停，沒提交的那一支會整支退回。
APPLIED_COUNT=0
FAILED_NAME=""
apply_batch() { # 檔名...
  local line name current="" ready=0
  APPLIED_COUNT=0 FAILED_NAME=""
  while read -r line; do
    line="${line%$'\r'}"
    case "$line" in
      "@@ready") ready=1 ;;
      "@@start "*) current="${line#@@start }"; echo "套用 $current" ;;
      "@@skip "*) echo "  ${line#@@skip } 已經套用過，略過。" ;;
      "@@done "*) APPLIED_COUNT=$((APPLIED_COUNT + 1)); current="" ;;
    esac
  done < <({ prepare_sql; printf '%s\n' '\echo @@ready'; for name in "$@"; do file_sql "$name"; done; } | psql_stdin)
  # 以「每一支都回報完成」為成功依據
  [ "$APPLIED_COUNT" -eq "$#" ] && return 0
  if [ "$ready" = 1 ]; then
    local all=("$@")
    FAILED_NAME="${current:-${all[$APPLIED_COUNT]}}"
  fi
  return 1
}

# 套用失敗後的說明
report_failure() {
  echo >&2
  if [ -z "$FAILED_NAME" ]; then
    echo "失敗：建立或寫入更新紀錄表時出錯，還沒有套用任何更新。上面的 ERROR 那一行是原因。" >&2
    echo "請把整個畫面複製下來回報。" >&2
    return 0
  fi
  echo "失敗：停在 $FAILED_NAME。上面的 ERROR 那一行是原因。" >&2
  echo "已成功 $APPLIED_COUNT 支並留下紀錄；失敗的這一支與之後的都沒有套用。" >&2
  if [ "$FAILED_NAME" = 06-two-stage-alerts-and-yearly-subs.sql ] && hint_alert_pct; then return 0; fi
  echo "請把整個畫面複製下來回報。修正後重新執行同一個指令，會從這一支接著做。" >&2
}

# 06 會新增「嚴重警示 95%」，且必須大於原本的提醒門檻；舊資料設 95 以上就會卡住
hint_alert_pct() {
  local col n
  col="$(psql_stdin <<<"SELECT column_name FROM information_schema.columns WHERE table_schema='costscale' AND table_name='budgets' AND column_name IN ('alert_pct','warn_pct') LIMIT 1;" | tr -d '\r')" || return 1
  [ -n "$col" ] || return 1
  n="$(psql_stdin <<<"SELECT count(*) FROM costscale.budgets WHERE $col >= 95;" | tr -d '\r')" || return 1
  [ "$n" != 0 ] || return 1
  {
    echo
    echo "原因：有 $n 筆預算的提醒門檻是 95% 以上。新版多了一道 95% 的嚴重警示，提醒門檻必須比它低。"
    echo "處理方式：先把這些提醒門檻改成 90%（整行複製執行）："
    local run="docker exec $CONTAINER"
    if [ "$INSIDE" = 1 ]; then run="docker compose exec db"; fi
    echo "  $run psql -U $DB_USER -d $DB_NAME -c \"UPDATE costscale.budgets SET $col = 90 WHERE $col >= 95;\""
    echo "再重新執行：$SELF up"
  } >&2
}

# ---------------- 指令 ----------------
cmd_status() {
  evaluate
  echo "資料庫：$DB_NAME"
  print_states
  print_summary
}

cmd_baseline() {
  evaluate
  write_records
  echo "資料庫：$DB_NAME"
  print_states
  print_summary
  if [ "$N_UNKNOWN" -gt 0 ]; then explain_unknown; exit 2; fi
}

cmd_up() {
  evaluate
  echo "資料庫：$DB_NAME"
  if [ "$RECORD_COUNT" -eq 0 ] && [ "$N_BYPROBE" -gt 0 ]; then
    echo "這個資料庫還沒有更新紀錄，先依現有結構判斷哪些已經套用："
    print_states
    print_summary
  fi
  if [ "$N_UNKNOWN" -gt 0 ]; then
    [ "$RECORD_COUNT" -gt 0 ] && print_states
    explain_unknown
    exit 2
  fi
  [ "$N_CHANGED" -gt 0 ] && echo "提醒：有 $N_CHANGED 支檔案內容與當時不同（執行 status 可看是哪幾支），不會重跑。"

  local i pending=()
  for i in "${!FILES[@]}"; do
    [ "${STATES[$i]}" = pending ] && pending+=("${FILES[$i]}")
  done

  if [ "${#pending[@]}" -eq 0 ]; then
    if [ "$N_BYPROBE" -gt 0 ]; then write_records; fi
    echo "資料庫已經是最新版，不需要套用任何東西。"
    return 0
  fi

  echo "即將套用 ${#pending[@]} 支更新："
  printf '  %s\n' "${pending[@]}"
  print_backup_hint
  confirm "要現在套用嗎？" || { echo "已取消，資料庫沒有任何改動。"; exit 1; }

  if ! apply_batch "${pending[@]}"; then
    report_failure
    exit 1
  fi
  echo "完成：套用了 $APPLIED_COUNT 支，資料庫已經是最新版。"
}

cmd_manual() { # apply|mark 檔名
  local action="$1" name="${2:-}" name_ok=0 f
  [ -n "$name" ] || die "請在後面加上檔名，例如：$SELF $action 15-billing-client-ids.sql"
  evaluate
  for f in "${FILES[@]}"; do [ "$f" = "$name" ] && name_ok=1; done
  [ "$name_ok" = 1 ] || die "找不到這支更新檔：$name"
  local i state="" answer=""
  for i in "${!FILES[@]}"; do
    if [ "${FILES[$i]}" = "$name" ]; then state="${STATES[$i]}"; fi
  done

  if [ "$action" = apply ]; then
    case "$state" in
      applied|byprobe|changed)
        if [ "$RERUN" != 1 ]; then
          echo "$name 已經套用過，沒有做任何事。"
          echo "確定要重跑才執行：$SELF apply $name --rerun（重跑可能改掉你的資料）"
          exit 1
        fi
        echo "警告：$name 已經套用過。重跑可能改掉或刪掉你現有的資料，請務必先備份。" ;;
      *) RERUN=0 ;;
    esac
    print_backup_hint
    confirm "要在資料庫「$DB_NAME」套用 $name 嗎？" || { echo "已取消，資料庫沒有任何改動。"; exit 1; }
    # 同時把判斷得出來的部分寫進紀錄，免得之後紀錄不完整
    apply_batch "$name" || { report_failure; exit 1; }
  else
    if [ "$state" = pending ] || [ "$state" = unknown ]; then
      echo "注意：依資料庫現在的結構，$name 看起來沒有套用過。"
      echo "把沒套用的記成已套用，之後就不會再套用它，儀表板可能出錯。"
      printf '確定要記成已套用，請輸入完整檔名後按 Enter（--yes 不能略過）：'
      read -r answer || true
      echo
      [ "${answer%$'\r'}" = "$name" ] || { echo "輸入的檔名不符，已取消。"; exit 1; }
    else
      confirm "要把 $name 記成「已經套用過」嗎？（只寫紀錄，不會改資料）" || { echo "已取消。"; exit 1; }
    fi
    write_records "$(record_sql "$name" "$(hash_of "$name")" baseline)"
  fi
  echo "完成。"
}

main() {
  local cmd="" args=() a
  for a in "$@"; do
    case "$a" in
      --yes|-y) ASSUME_YES=1 ;;
      --rerun) RERUN=1 ;;
      -h|--help) usage; exit 0 ;;
      *) if [ -z "$cmd" ]; then cmd="$a"; else args+=("$a"); fi ;;
    esac
  done
  case "$cmd" in
    status|up|baseline) [ "${#args[@]}" -eq 0 ] || { usage; exit 1; } ;;
    apply|mark) [ "${#args[@]}" -le 1 ] || { usage; exit 1; } ;;
    *) usage; exit 1 ;;
  esac
  [ "$RERUN" = 0 ] || [ "$cmd" = apply ] || { usage; exit 1; }
  find_container
  if [ "$cmd" != status ]; then acquire_lock; fi   # status 只讀，不用鎖
  case "$cmd" in
    status) cmd_status ;;
    up) cmd_up ;;
    baseline) cmd_baseline ;;
    apply|mark) cmd_manual "$cmd" "${args[0]:-}" ;;
  esac
}

main "$@"
