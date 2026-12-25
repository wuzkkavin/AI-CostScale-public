#!/usr/bin/env bash
# scripts/migrate.sh 的驗收測試。只給本機使用，不得在正式主機執行。
# 用法：bash scripts/dev/test-migrate.sh 資料庫容器名稱（也可以改用環境變數 DEV_DB_CONTAINER）
# 各情境用自己的測試資料庫同時執行，輸出分段印出；任何一段失敗，結束碼就非 0。
# 只建立、寫入、刪除 costscale_migtest_ 開頭的固定幾個資料庫；結束時（含失敗中斷）一律刪掉。
set -euo pipefail
export LC_ALL=C

readonly CONTAINER="${1:-${DEV_DB_CONTAINER:-}}"
case "$CONTAINER" in
  ""|-*)
    cat >&2 <<'USAGE'
沒有指定資料庫容器，沒有執行任何測試。
用法：bash scripts/dev/test-migrate.sh 資料庫容器名稱
或：  DEV_DB_CONTAINER=資料庫容器名稱 bash scripts/dev/test-migrate.sh
容器名稱用 docker ps 查，IMAGE 欄是 postgres 的那一個。
USAGE
    exit 2 ;;
esac
readonly DB_NEW=costscale_migtest_new DB_OLD=costscale_migtest_old DB_SEED=costscale_migtest_seed
readonly DB_CHANGED=costscale_migtest_a DB_FAIL=costscale_migtest_b DB_EMPTY=costscale_migtest_c
readonly DB_LOCK=costscale_migtest_d DB_ALERT=costscale_migtest_e DB_MANUAL=costscale_migtest_f
readonly DB_INSIDE=costscale_migtest_g
readonly ALL_DBS="$DB_NEW $DB_OLD $DB_SEED $DB_CHANGED $DB_FAIL $DB_EMPTY $DB_LOCK $DB_ALERT $DB_MANUAL $DB_INSIDE"
readonly EXPECTED_CHECKS=48
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
readonly SCRIPT_DIR ROOT_DIR
TMP="$(mktemp -d)"
FAILED=0

guard() {
  case "$1" in
    costscale_migtest_new|costscale_migtest_old|costscale_migtest_seed) ;;
    costscale_migtest_[a-g]) ;;
    *) echo "中止：不允許操作資料庫「$1」" >&2; exit 1 ;;
  esac
}
admin() { docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$CONTAINER" psql -X -q -U costscale -d postgres -v ON_ERROR_STOP=1 -At -f -; }
# 一次連線刪掉（必要時再建立）全部測試庫；每個庫名都先檢查
reset_dbs() { # drop | create
  local db sql=""
  for db in $ALL_DBS; do
    guard "$db"
    sql+="DROP DATABASE IF EXISTS $db WITH (FORCE);"$'\n'
    if [ "$1" = create ]; then sql+="CREATE DATABASE $db;"$'\n'; fi
  done
  admin <<<"$sql"
}
psql_db() { local db="$1"; guard "$db"; docker exec -i -e PGCLIENTENCODING=UTF8 "$CONTAINER" psql -X -q -U costscale -d "$db" -v ON_ERROR_STOP=1 -At -F '|' -f -; }
q() { psql_db "$1" <<<"$2" | tr -d '\r'; }
# 比照容器第一次啟動：依檔名順序套前 N 支
init_db() {
  local db="$1" n="$2" i=0 f
  for f in "$ROOT_DIR"/db/init/*.sql; do
    i=$((i + 1)); [ "$i" -le "$n" ] || break
    tr -d '\r' < "$f"; printf '\n;\n'
  done | psql_db "$db" >/dev/null 2>"$TMP/init-$db.log" || { cat "$TMP/init-$db.log" >&2; exit 1; }
}
# 直接指定容器省時間；C 段的第一次呼叫清空，讓 migrate.sh 自己找（測預設行為）
USE_CONTAINER="$CONTAINER"
mig() { local db="$1"; shift; guard "$db"; COSTSCALE_DB_CONTAINER="$USE_CONTAINER" COSTSCALE_DB_NAME="$db" bash "$ROOT_DIR/scripts/migrate.sh" "$@"; }
dump() { guard "$1"; docker exec "$CONTAINER" pg_dump -U costscale -d "$1" --schema-only -n costscale </dev/null | tr -d '\r' | grep -vE '^\\(un)?restrict '; }
snapshot() { dump "$1"; q "$1" "SELECT * FROM costscale.schema_migrations ORDER BY filename;"; }
check() { # 說明 指令...
  local label="$1"; shift
  if "$@"; then echo "  通過  $label"; else echo "  失敗  $label"; FAILED=$((FAILED + 1)); fi
}
has() { grep -qF -- "$2" <<<"$1"; }
eq() { [ "$1" = "$2" ]; }

cleanup() {
  wait 2>/dev/null || true
  reset_dbs drop || true
  rm -rf "$TMP"
}
trap cleanup EXIT

TOTAL=0
for f in "$ROOT_DIR"/db/init/*.sql; do TOTAL=$((TOTAL + 1)); done

sc_new() {
echo "== C. 全新庫（$TOTAL 支全套、沒有紀錄）"
USE_CONTAINER=""
out="$(mig "$DB_NEW" status)"; echo "$out" | tail -n 2
check "紀錄表是空的時顯示全部已套用（容器由 docker compose 自動找到）" has "$out" "已套用 $TOTAL、未套用 0、無法判斷 0"
USE_CONTAINER="$CONTAINER"
q "$DB_NEW" "DROP TABLE costscale.schema_migrations;" >/dev/null
out="$(mig "$DB_NEW" status)"
check "沒有紀錄表時，36 以外全部已套用" has "$out" "已套用 $((TOTAL - 1))、未套用 1、無法判斷 0"
check "status 沒有改動資料庫" eq "$(q "$DB_NEW" "SELECT to_regclass('costscale.schema_migrations') IS NULL;")" t
mig "$DB_NEW" up --yes >/dev/null
check "up 之後全部已套用" has "$(mig "$DB_NEW" status)" "已套用 $TOTAL、未套用 0"

}

sc_old() {
echo "== A、D. 舊庫（只套前 20 支、沒有紀錄表、已有資料）"
init_db "$DB_OLD" 20
q "$DB_OLD" "
INSERT INTO costscale.apps (name, description, billing_client_ids) VALUES ('mig-a','第一個','{x}'), ('mig-b',NULL,NULL);
INSERT INTO costscale.subscriptions (service, plan, fee, currency, billing_day) VALUES ('Claude','5x',200,'USD',3), ('本地服務',NULL,330,'TWD',10);
INSERT INTO costscale.subscription_charges (sub_id, charged_on, fee, currency, fx_rate, fx_source, amount_twd) VALUES (1,'2026-01-03',200,'USD',32,'test',6400);
INSERT INTO costscale.billing_daily (source, day, project_id, client_id, service, sku, currency, net) VALUES ('s','2026-01-01','p','c','v','k','TWD',12.345678);
UPDATE costscale.settings SET value='31.9' WHERE key='fx_usd_twd';
" >/dev/null
# 只比升級前就有的欄位
DATA_SQL="
SELECT id, name, description, billing_client_ids, status, created_at FROM costscale.apps ORDER BY id;
SELECT id, service, plan, fee, currency, billing_day, billing_cycle FROM costscale.subscriptions ORDER BY id;
SELECT id, sub_id, charged_on, fee, currency, fx_rate, amount_twd, created_at FROM costscale.subscription_charges ORDER BY id;
SELECT id, source, day, project_id, client_id, sku, net FROM costscale.billing_daily ORDER BY id;
SELECT key, value FROM costscale.settings WHERE key IN ('fx_usd_twd','fx_markup_pct') ORDER BY key;"
data_before="$(q "$DB_OLD" "$DATA_SQL")"
out="$(echo no | mig "$DB_OLD" up || true)"
check "回答 no 會取消" has "$out" "已取消"
check "取消後沒有建立任何東西" eq "$(q "$DB_OLD" "SELECT to_regclass('costscale.schema_migrations') IS NULL;")" t
out="$(echo yes | mig "$DB_OLD" up)"
echo "$out" | grep -E '^(合計|即將|完成)|pg_dump'
check "回答 yes 會套用" has "$out" "完成：套用了 $((TOTAL - 20)) 支"
dump "$DB_OLD" > "$TMP/old.sql"
diff_lines="$(diff "$TMP/old.sql" "$TMP/new.sql" | grep -c '^[<>]' || true)"
echo "  結構比對：$(grep -c . "$TMP/new.sql") 行，差異 $diff_lines 行"
check "升級後結構與全新庫完全相同" eq "$diff_lines" 0
check "資料內容不變（$(printf '%s\n' "$data_before" | grep -c .) 列）" eq "$data_before" "$(q "$DB_OLD" "$DATA_SQL")"
echo "  紀錄來源：$(q "$DB_OLD" "SELECT string_agg(source || ' ' || n, '、' ORDER BY source) FROM (SELECT source, count(*) n FROM costscale.schema_migrations GROUP BY source) x;")"
check "前 20 支記為 baseline" eq "$(q "$DB_OLD" "SELECT count(*) FROM costscale.schema_migrations WHERE source='baseline';")" 20

echo "== B. 再跑一次 up --yes"
before="$(snapshot "$DB_OLD")"
out="$(mig "$DB_OLD" up --yes)"; echo "$out" | tail -n 1
check "顯示不需要套用" has "$out" "不需要套用任何東西"
check "結構與紀錄沒有任何變動" eq "$before" "$(snapshot "$DB_OLD")"

}

sc_changed() {
echo "== F. 檔案內容被改過"
init_db "$DB_CHANGED" "$TOTAL"
mig "$DB_CHANGED" baseline >/dev/null
mkdir "$TMP/changed"; cp "$ROOT_DIR"/db/init/*.sql "$TMP/changed/"
printf -- '-- 改過\n' >> "$TMP/changed/02-gcp-usage.sql"
sed 's/\r*$/\r/' "$ROOT_DIR/db/init/03-gcp-usage-cost.sql" > "$TMP/changed/03-gcp-usage-cost.sql"
out="$(MIGRATIONS_DIR="$TMP/changed" mig "$DB_CHANGED" status)"
echo "$out" | grep '內容不同  '
check "改過內容的那一支被標示" has "$out" "內容不同  02-gcp-usage.sql"
check "只換成 CRLF 換行不算改過" has "$out" "內容與當時不同 1"

}

sc_fail() {
echo "== E. 某一支失敗"
init_db "$DB_FAIL" 20
mig "$DB_FAIL" baseline >/dev/null
mkdir "$TMP/fail"; cp "$ROOT_DIR"/db/init/*.sql "$TMP/fail/"
echo "CREATE TABLE costscale.t_ok (id int);" > "$TMP/fail/90-ok.sql"
printf 'CREATE TABLE costscale.t_half (id int);\nSELECT * FROM costscale.no_such_table;\n' > "$TMP/fail/91-fail.sql"
echo "CREATE TABLE costscale.t_after (id int);" > "$TMP/fail/92-after.sql"
rc=0; out="$(MIGRATIONS_DIR="$TMP/fail" mig "$DB_FAIL" up --yes 2>&1)" || rc=$?
echo "$out" | grep -E 'ERROR|失敗|已成功'
check "結束碼非 0（實際 $rc）" test "$rc" -ne 0
check "停在 91-fail.sql" has "$out" "停在 91-fail.sql"
check "前面套過的有紀錄、失敗與之後的沒有" eq "$(q "$DB_FAIL" "SELECT string_agg(filename, ',' ORDER BY filename) FROM costscale.schema_migrations WHERE filename >= '90';")" "90-ok.sql"
check "失敗那一支沒有留下半套" eq "$(q "$DB_FAIL" "SELECT (to_regclass('costscale.t_ok') IS NOT NULL) AND to_regclass('costscale.t_half') IS NULL AND to_regclass('costscale.t_after') IS NULL;")" t
}

sc_unknown() {
echo "== 無法判斷：只套了一半、又不能重跑的更新"
init_db "$DB_SEED" 20
q "$DB_SEED" "DROP INDEX costscale.idx_apps_billing_clients;" >/dev/null
rc=0; out="$(mig "$DB_SEED" up --yes)" || rc=$?
check "標為無法判斷並停止（結束碼 $rc）" eq "$rc" 2
check "列出是哪一支" has "$out" "無法判斷  15-billing-client-ids.sql"
check "什麼都沒有改" eq "$(q "$DB_SEED" "SELECT to_regclass('costscale.schema_migrations') IS NULL AND to_regclass('costscale.spike_alerts') IS NULL;")" t
out="$(mig "$DB_SEED" baseline || true)"
check "baseline 不把它記成已套用" eq "$(q "$DB_SEED" "SELECT count(*) FROM costscale.schema_migrations WHERE filename LIKE '15-%';")" 0
mig "$DB_SEED" apply 15-billing-client-ids.sql --yes >/dev/null
mig "$DB_SEED" up --yes >/dev/null
check "人工套用後可以正常升級完成" has "$(mig "$DB_SEED" status)" "已套用 $TOTAL、未套用 0、無法判斷 0"

}

sc_empty() {
echo "== 空資料庫"
check "全部顯示未套用" has "$(mig "$DB_EMPTY" status)" "已套用 0、未套用 $TOTAL"
mig "$DB_EMPTY" up --yes >/dev/null
check "up 可以從零建到最新" eq "$(dump "$DB_EMPTY")" "$(cat "$TMP/new.sql")"
}

sc_lock() {
echo "== 同時跑兩個 up"
init_db "$DB_LOCK" "$TOTAL"
q "$DB_LOCK" "INSERT INTO costscale.subscriptions (service, fee, billing_day) VALUES ('x', 100, 1);" >/dev/null
mig "$DB_LOCK" baseline >/dev/null
mkdir "$TMP/lock"; cp "$ROOT_DIR"/db/init/*.sql "$TMP/lock/"
printf 'SELECT pg_sleep(4);\nUPDATE costscale.subscriptions SET fee = fee * 2;\n' > "$TMP/lock/90-double.sql"
local r1=0 r2=0 p1 p2 both
MIGRATIONS_DIR="$TMP/lock" mig "$DB_LOCK" up --yes > "$TMP/lock1.out" 2>&1 & p1=$!
MIGRATIONS_DIR="$TMP/lock" mig "$DB_LOCK" up --yes > "$TMP/lock2.out" 2>&1 & p2=$!
wait "$p1" || r1=$?; wait "$p2" || r2=$?
both="$(cat "$TMP/lock1.out" "$TMP/lock2.out")"
check "其中一個說另一個升級正在進行（結束碼 $r1、$r2）" eq "$((r1 + r2))" 3
check "訊息正確" has "$both" "另一個升級正在進行"
check "fee 只乘一次" eq "$(q "$DB_LOCK" "SELECT fee FROM costscale.subscriptions;")" 200
echo "INSERT INTO costscale.schema_migrations VALUES ('92-skip.sql', now(), 'x', 'applied');" > "$TMP/lock/91-other.sql"
echo "UPDATE costscale.subscriptions SET fee = fee * 2;" > "$TMP/lock/92-skip.sql"
both="$(MIGRATIONS_DIR="$TMP/lock" mig "$DB_LOCK" up --yes)"
check "交易內查到已套用就略過" has "$both" "92-skip.sql 已經套用過，略過"
check "略過的那支沒有執行" eq "$(q "$DB_LOCK" "SELECT fee FROM costscale.subscriptions;")" 200
}

sc_alert() {
echo "== 提醒門檻 95 以上的舊資料"
init_db "$DB_ALERT" 5
q "$DB_ALERT" "INSERT INTO costscale.budgets (scope, monthly_limit, alert_pct) VALUES ('global', 100, 97);" >/dev/null
local rc=0 out cmd
out="$(mig "$DB_ALERT" up --yes 2>&1)" || rc=$?
cmd="$(grep -E '^  docker exec .* psql ' <<<"$out" || true)"
echo "$out" | grep -E '^(失敗|原因)'
check "停在 06 並給出處理指令" has "$cmd" "-d $DB_ALERT -c"
if has "$cmd" "-d $DB_ALERT -c"; then bash -c "$cmd" </dev/null >/dev/null; fi
check "照做之後可以升級完成" has "$(mig "$DB_ALERT" up --yes)" "資料庫已經是最新版"
}

sc_manual() {
echo "== 人工指令的防呆與錯誤訊息"
init_db "$DB_MANUAL" 20
local rc=0 out
q "$DB_MANUAL" "CREATE TABLE costscale.schema_migrations (filename text PRIMARY KEY, checksum text);" >/dev/null
out="$(mig "$DB_MANUAL" up --yes 2>&1)" || rc=$?
check "紀錄表寫不進去時不怪到更新檔" has "$out" "還沒有套用任何更新"
check "訊息沒有說停在某一支" test -z "$(grep -F '停在' <<<"$out" || true)"
q "$DB_MANUAL" "DROP TABLE costscale.schema_migrations;" >/dev/null
rc=0; out="$(echo yes | mig "$DB_MANUAL" mark 35-spike-alerts.sql --yes)" || rc=$?
check "mark 沒套用過的檔：--yes 不能略過檔名確認" has "$out" "看起來沒有套用過"
check "檔名不符就取消" eq "$rc:$(q "$DB_MANUAL" "SELECT to_regclass('costscale.schema_migrations') IS NULL;")" "1:t"
echo 35-spike-alerts.sql | mig "$DB_MANUAL" mark 35-spike-alerts.sql >/dev/null
check "輸入正確檔名才寫紀錄" eq "$(q "$DB_MANUAL" "SELECT source FROM costscale.schema_migrations WHERE filename = '35-spike-alerts.sql';")" baseline
rc=0; out="$(mig "$DB_MANUAL" apply 15-billing-client-ids.sql --yes)" || rc=$?
check "apply 已套用的檔會拒絕" has "$rc $out" "1 15-billing-client-ids.sql 已經套用過"
out="$(mig "$DB_MANUAL" apply 15-billing-client-ids.sql --rerun --yes)"
check "加 --rerun 才重跑，而且有警告" has "$out" "警告"
check "重跑真的有執行" has "$out" "套用 15-billing-client-ids.sql"
rc=0; out="$(COSTSCALE_DB_CONTAINER=no-such-container COSTSCALE_DB_NAME="$DB_MANUAL" bash "$ROOT_DIR/scripts/migrate.sh" up --yes 2>&1)" || rc=$?
check "容器名稱錯誤時提示檢查 COSTSCALE_DB_CONTAINER" has "$out" "檢查名稱有沒有打錯"
}

# 本機安裝模式的 Windows 電腦沒有 bash，改把腳本複製進資料庫容器執行
sc_inside() {
echo "== 在資料庫容器裡執行（電腦上沒有 bash 的做法）"
init_db "$DB_INSIDE" 20
export MSYS_NO_PATHCONV=1   # Git Bash 會把容器裡的路徑換成 Windows 路徑
local dir=/tmp/costscale-migtest rc=0 out
docker exec -i "$CONTAINER" sh -c "rm -rf $dir && mkdir -p $dir /docker-entrypoint-initdb.d" </dev/null
tar -C "$ROOT_DIR" -cf - db/init scripts/migrate.sh | docker exec -i "$CONTAINER" tar -C "$dir" -xf -
# 沒有掛 db/init 的測試容器，補上紀錄表那一支；已經有的不動
docker exec -i "$CONTAINER" sh -c "[ -e /docker-entrypoint-initdb.d/36-schema-migrations.sql ] || cp $dir/db/init/36-schema-migrations.sql /docker-entrypoint-initdb.d/" </dev/null
inside() { docker exec -i -e COSTSCALE_DB_NAME="$DB_INSIDE" -e MIGRATIONS_DIR="$dir/db/init" "$CONTAINER" bash "$dir/scripts/migrate.sh" "$@"; }
out="$(inside status </dev/null)"
check "status 看得到前 20 支已套用" has "$out" "已套用 20、未套用 $((TOTAL - 20))、無法判斷 0"
out="$(echo yes | inside up)"
check "up 可以升級完成" has "$out" "完成：套用了 $((TOTAL - 20)) 支"
check "備份指令不用 PowerShell 會弄壞的 >" has "$out" "docker compose cp db:/tmp/backup.dump"
check "結構與全新庫完全相同" eq "$(dump "$DB_INSIDE")" "$(cat "$TMP/new.sql")"
out="$(inside apply 15-billing-client-ids.sql --yes </dev/null)" || rc=$?
check "提示的指令是在容器裡執行的寫法" has "$rc $out" "docker compose exec db bash /tmp/migrate.sh apply"
docker exec -i "$CONTAINER" rm -rf "$dir" </dev/null
}

# 先建好所有測試庫與「全新庫結構」這個比對基準，再同時跑各情境
reset_dbs create
init_db "$DB_NEW" "$TOTAL"
dump "$DB_NEW" > "$TMP/new.sql"

SCENARIOS="new old changed fail unknown empty lock alert manual inside"
PIDS=()
for name in $SCENARIOS; do
  ( FAILED=0; "sc_$name"; [ "$FAILED" -eq 0 ] ) > "$TMP/sc-$name.log" 2>&1 &
  PIDS+=("$!")
done
i=0
for name in $SCENARIOS; do
  rc=0; wait "${PIDS[$i]}" || rc=$?
  cat "$TMP/sc-$name.log"
  if [ "$rc" -ne 0 ]; then echo "  此段失敗（結束碼 $rc）"; FAILED=$((FAILED + 1)); fi
  echo
  i=$((i + 1))
done
PASSED="$(cat "$TMP"/sc-*.log | grep -c '^  通過' || true)"

echo "== G. 語法與清理"
SHELL_FAILED="$FAILED"
check "bash -n scripts/migrate.sh" bash -n "$ROOT_DIR/scripts/migrate.sh"
reset_dbs drop
dbs="$(admin <<<"SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE NOT datistemplate;" | tr -d '\r')"
echo "  目前的資料庫：$dbs"
check "測試庫已全部刪除" test -z "$(grep -o 'costscale_migtest_[a-z]*' <<<"$dbs" || true)"
PASSED=$((PASSED + 2 - (FAILED - SHELL_FAILED)))
echo "  通過 $PASSED / $EXPECTED_CHECKS 項"
if [ "$PASSED" -ne "$EXPECTED_CHECKS" ] && [ "$FAILED" -eq 0 ]; then FAILED=1; fi

echo
if [ "$FAILED" -eq 0 ]; then echo "全部通過（${SECONDS} 秒）"; else echo "有 $FAILED 項失敗（${SECONDS} 秒）"; exit 1; fi
