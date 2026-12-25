#!/usr/bin/env bash
# 重建本機假資料庫 costscale_devseed。只給本機測試用，不得在正式主機執行。
# 用法：bash scripts/dev/dev-db.sh
# 容器名稱可用環境變數 DEV_DB_CONTAINER 覆寫。
set -euo pipefail

# 庫名寫死。這支腳本只建立、刪除、寫入這一個資料庫。
readonly DB_NAME="costscale_devseed"
readonly CONTAINER="${DEV_DB_CONTAINER:-costscale-db-1}"

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "$DB_NAME" ]; }; then
  echo "中止：本腳本只能操作 $DB_NAME，收到的參數是「$*」。" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
readonly SCRIPT_DIR ROOT_DIR

# 只用來建立與刪除假資料庫
admin_sql() {
  docker exec -i "$CONTAINER" psql -U costscale -d postgres -v ON_ERROR_STOP=1 -q -c "$1" </dev/null
}

apply_file() {
  local file="$1"
  echo "套用 ${file#"$ROOT_DIR"/}"
  if ! docker exec -i "$CONTAINER" psql -U costscale -d costscale_devseed \
        -v ON_ERROR_STOP=1 -q -o /dev/null -f - < "$file"; then
    echo "失敗：套用 ${file#"$ROOT_DIR"/} 時發生錯誤，已停止。" >&2
    exit 1
  fi
}

echo "容器：$CONTAINER　資料庫：$DB_NAME"
admin_sql "DROP DATABASE IF EXISTS costscale_devseed WITH (FORCE);" || { echo "失敗：刪除舊的 $DB_NAME" >&2; exit 1; }
admin_sql "CREATE DATABASE costscale_devseed;" || { echo "失敗：建立 $DB_NAME" >&2; exit 1; }

apply_file "$SCRIPT_DIR/litellm-tables.sql"

# 依檔名順序（LC_ALL=C 讓排序結果固定）
export LC_ALL=C
for f in "$ROOT_DIR"/db/init/*.sql; do
  apply_file "$f"
done

apply_file "$SCRIPT_DIR/seed-dev.sql"

echo "各表筆數："
docker exec -i "$CONTAINER" psql -U costscale -d costscale_devseed -v ON_ERROR_STOP=1 -At -F '  ' -f - <<'SQL'
SELECT table_schema || '.' || table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
                           false, true, '')))[1]::text
  FROM information_schema.tables
 WHERE table_schema IN ('costscale', 'public') AND table_type = 'BASE TABLE'
 ORDER BY table_schema, table_name;
SQL
echo "完成。"
