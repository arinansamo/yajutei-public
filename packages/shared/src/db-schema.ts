/**
 * 記録係がためる SQLite の表の形。記録係が表を作るのにも、名簿を眺めるページのテストが同じ表を作るのにも使う。
 *
 * 罠の種類によらない項目は attacks の列に、罠ごとの項目は detail に JSON でまとめて入れる。
 * 時刻はミリ秒まで書いた UTC の ISO 8601 で入れるので、文字列の並びがそのまま時刻の並びになる。
 * 何度流しても同じ表ができる（もうあれば何もしない）。
 * あとから足した列は、前からある DB には ATTACK_ADDED_COLUMNS を見て足す（記録係が開くときに足す）。
 */

/**
 * attacks にあとから足した列。前からある DB には無いので、記録係が開くときに足す。
 * 攻撃元の IP から割り出した場所（MaxMind の GeoLite2）。割り出せなかったものは NULL。
 */
export const ATTACK_ADDED_COLUMNS = [
  // 国（ISO 3166-1 の 2 文字。日本なら JP）
  ["country", "TEXT"],
  // 都市の名前（日本語の名前があれば日本語）
  ["city", "TEXT"],
  ["latitude", "REAL"],
  ["longitude", "REAL"],
  // 回線の番号（AS 番号）と持ち主（Google LLC など）
  ["asn", "INTEGER"],
  ["as_org", "TEXT"],
] as const;

export const DB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS attacks (
  id INTEGER PRIMARY KEY,
  trap TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  source_ip TEXT NOT NULL,
  source_port INTEGER NOT NULL,
  detail TEXT NOT NULL,
${ATTACK_ADDED_COLUMNS.map(([name, type]) => `  ${name} ${type}`).join(",\n")}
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
