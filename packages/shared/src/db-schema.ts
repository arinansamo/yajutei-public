/**
 * 記録係がためる SQLite の表の形。記録係が表を作るのにも、名簿を眺めるページのテストが同じ表を作るのにも使う。
 *
 * 罠の種類によらない項目は attacks の列に、罠ごとの項目は detail に JSON でまとめて入れる。
 * 時刻はミリ秒まで書いた UTC の ISO 8601 で入れるので、文字列の並びがそのまま時刻の並びになる。
 * 何度流しても同じ表ができる（もうあれば何もしない）。
 */
export const DB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS attacks (
  id INTEGER PRIMARY KEY,
  trap TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  source_ip TEXT NOT NULL,
  source_port INTEGER NOT NULL,
  detail TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS attacks_started_at ON attacks (started_at);
CREATE INDEX IF NOT EXISTS attacks_trap_started_at ON attacks (trap, started_at);
-- 送り元と日（UTC）ごとの件数。stored は中身ごとためた数、counted は上限を超えて数だけ数えた数
CREATE TABLE IF NOT EXISTS source_days (
  source_key TEXT NOT NULL,
  day TEXT NOT NULL,
  stored INTEGER NOT NULL,
  counted INTEGER NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (source_key, day)
) STRICT, WITHOUT ROWID;
`;
