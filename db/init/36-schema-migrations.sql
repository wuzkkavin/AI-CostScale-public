-- 資料庫更新紀錄：記下每一支 db/init 檔案有沒有套用過。
-- 全新安裝時這裡只建表、不寫紀錄；scripts/migrate.sh 會依資料庫實際結構判斷。
CREATE TABLE IF NOT EXISTS costscale.schema_migrations (
  filename   TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  checksum   TEXT NOT NULL,
  source     TEXT NOT NULL CHECK (source IN ('applied', 'baseline'))
);
COMMENT ON TABLE costscale.schema_migrations IS
  '資料庫更新紀錄。source=applied 是 migrate.sh 實際套用的；baseline 是依既有結構判定早已套用的。';
