/**
 * 記録係がためる SQLite の表の形。記録係が表を作るのにも、名簿を眺めるページのテストが同じ表を作るのにも使う。
 *
 * 罠の種類によらない項目は attacks の列に、罠ごとの項目は detail に JSON でまとめて入れる。
 * 時刻はミリ秒まで書いた UTC の ISO 8601 で入れるので、文字列の並びがそのまま時刻の並びになる。
 * 何度流しても同じ表ができる（もうあれば何もしない）。
 * あとから足した列は、前からある DB には ATTACK_ADDED_COLUMNS を見て足す（記録係が開くときに足す）。
 *
 * rollup_ で始まる表は、消さない集計表。記録係が記録を 1 件受け取るたびに、同じまとまりの中で足す（rollup.ts）。
 * 上限を超えて中身を捨て、件数だけ数えた記録も、rollup_hours（時間・罠・国・都市ごとの件数と奪った時間）には足す。
 * 中身の要る送り元・ログイン・ページの集計表には、中身ごとためた記録だけを足す。
 * 画面に出す数字（これまでの件数・奪った時間・国ごとの件数・番付など）はここから読むので、
 * DB が満杯に近づいて古い生の記録を消しても、数字は減らない。ページを開くたびに生の記録を全部数え直さずにも済む。
 * 主キーに入る文字の列は、分からないときも NULL ではなく '' にする（NULL どうしは同じ束にまとまらないため）。
 *
 * 送り元・ログイン・ページの集計表は、攻撃者が送る値の種類だけ行が増える。でたらめな値を送り続けられると、
 * 消さない表が DB を埋め、生の記録までためられなくなるので、行の数に上限（ROLLUP_ROW_LIMITS）を置く。
 * 上限に達した表には新しい行を作らず、新しい値の分は rollup_spill の 1 行に件数だけ足す（前からある行は今までどおり足す）。
 */

/** 消さない集計表の名前。前からある DB に無い表は、記録係が開くときに作り、今ある生の記録から一度だけ数え直して入れる。 */
export const ROLLUP_TABLES = [
  "rollup_hours",
  "rollup_sources",
  "rollup_logins",
  "rollup_paths",
] as const;

/** 消さない集計表の名前の型。 */
export type RollupTable = (typeof ROLLUP_TABLES)[number];

/**
 * 攻撃者が送る値で行が増える集計表の、行の数の上限。DB の上限（サーバーでは 10 GiB）に比べて十分小さくなるよう決める。
 * 大きさは、索引の分も含めた 1 行あたりの見積もり（ふつうの値の場合と、いちばん長い値を送られ続けた場合）。
 */
export const ROLLUP_ROW_LIMITS = {
  // 送り元（IPv4 か IPv6 の /64）。1 行 200 バイトほどで、20 万行で 40 MB ほど
  rollup_sources: 200_000,
  // 名前と合言葉（それぞれ 256 文字まで）。ふつうは 1 行 100 バイトほどで 10 MB、いちばん長いと 1 行 1〜3 KB で 100〜300 MB
  rollup_logins: 100_000,
  // メソッドとページ（2048 文字まで）。ふつうは 1 行 200 バイトほどで 10 MB、いちばん長いと 1 行 4 KB ほどで 200 MB
  rollup_paths: 50_000,
} as const;

/** 行の数に上限のある集計表の名前の型。 */
export type LimitedRollupTable = keyof typeof ROLLUP_ROW_LIMITS;

/** DB の大きさの上限（バイト）の既定。記録係の上限にも、来客名簿の満杯メーターにも使う。 */
export const DEFAULT_DB_MAX_BYTES = 1024 ** 3;

/**
 * attacks にあとから足した列。前からある DB には無いので、記録係が開くときに足す。
 */
export const ATTACK_ADDED_COLUMNS = [
  // 攻撃元の IP から割り出した場所（MaxMind の GeoLite2）。割り出せなかったものは NULL
  // 国（ISO 3166-1 の 2 文字。日本なら JP）
  ["country", "TEXT"],
  // 都市の名前（日本語の名前があれば日本語）
  ["city", "TEXT"],
  ["latitude", "REAL"],
  ["longitude", "REAL"],
  // 回線の番号（AS 番号）と持ち主（Google LLC など）
  ["asn", "INTEGER"],
  ["as_org", "TEXT"],
  // 同じ送り元が、同じ時間（UTC の 1 時間）に、同じ罠へ同じ中身を繰り返したときは、1 行にまとめて回数を数える。
  // 行の started_at・ended_at・送り元のポート・場所は、最初の 1 回のもの。
  // まとめる目印（送り元・罠・時間・中身から作る）。まとめられない行（前からある記録や、終わった時間に始まった記録）は NULL
  ["repeat_key", "TEXT"],
  // この行にまとめた回数（最初の 1 回を含む）
  ["repeat_count", "INTEGER NOT NULL DEFAULT 1"],
  // 2 回目からの分の、捕まえていた長さの合計（ミリ秒）。1 回目の分は ended_at − started_at
  ["repeat_held_ms", "INTEGER NOT NULL DEFAULT 0"],
  // 最後の 1 回の、相手が離れた時刻。1 回だけなら NULL
  ["last_ended_at", "TEXT"],
] as const;

/**
 * attacks のあとから足した列に付ける索引。前からある DB では列を足したあとでないと作れないので、
 * DB_SCHEMA_SQL とは分け、記録係が列を足したあとに流す。
 * まとめる目印は、まとめられる行どうしで重ならない（同じ目印の 2 回目からは、前の行に足すため）。
 */
export const ATTACK_ADDED_INDEXES_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS attacks_repeat_key ON attacks (repeat_key) WHERE repeat_key IS NOT NULL;
`;

/**
 * daily_totals にあとから足した列。前からある DB には無いので、記録係が開くときに足す（前の日の分は 0）。
 */
export const DAILY_TOTALS_ADDED_COLUMNS = [
  // 記録の DB の使い具合が線（記録係の RAW_STOP_RATIO）を超えていたので、中身を捨てて数だけ数えた数
  ["over_usage", "INTEGER NOT NULL DEFAULT 0"],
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
-- 送り元と日（UTC）ごとの件数。stored は中身ごとためた数、counted は上限を超えて数だけ数えた数。
-- 記録係は、おとといより前の日の行を、日ごとに source_key が '*' の 1 行へ畳む（集計表に入れない送り元の行は畳まずに残す）
CREATE TABLE IF NOT EXISTS source_days (
  source_key TEXT NOT NULL,
  day TEXT NOT NULL,
  stored INTEGER NOT NULL,
  counted INTEGER NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (source_key, day)
) STRICT, WITHOUT ROWID;
-- IPv6 の /48（networkKey）と日（UTC）ごとに、中身ごとためた数。/48 ごとの 1 日の上限を確かめるのに使う。
-- 上限を確かめるためだけの表なので、記録係が古い日の行を消す
CREATE TABLE IF NOT EXISTS network_days (
  network_key TEXT NOT NULL,
  day TEXT NOT NULL,
  stored INTEGER NOT NULL,
  PRIMARY KEY (network_key, day)
) STRICT, WITHOUT ROWID;
-- 日（UTC）ごとの、すべての送り元を合わせた件数。1 日に中身ごとためる総数の上限を確かめるのに使う。
-- stored は中身ごとためた数、over_source は同じ送り元の 1 日の上限を超えて数だけ数えた数、
-- over_total は 1 日の総数の上限を超えて数だけ数えた数（これが 1 以上の日は、総数の上限に届いた日）。
-- あとから足した列は DAILY_TOTALS_ADDED_COLUMNS
CREATE TABLE IF NOT EXISTS daily_totals (
  day TEXT NOT NULL PRIMARY KEY,
  stored INTEGER NOT NULL,
  over_source INTEGER NOT NULL,
  over_total INTEGER NOT NULL,
${DAILY_TOTALS_ADDED_COLUMNS.map(([name, type]) => `  ${name} ${type}`).join(",\n")}
) STRICT, WITHOUT ROWID;
-- 1 時間（UTC の 'YYYY-MM-DDTHH'）・罠・国・都市ごとの件数と、奪った時間の合計（ミリ秒）。
-- 1 時間ごとにするのは、日本時間の「今日」（UTC の 15 時から次の 15 時）を 24 個の束から出せるようにするため。
-- 国と都市は、分からなければ ''。緯度経度は、その束で最初に分かった場所（分からなければ NULL）
CREATE TABLE IF NOT EXISTS rollup_hours (
  hour TEXT NOT NULL,
  trap TEXT NOT NULL,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  count INTEGER NOT NULL,
  held_ms INTEGER NOT NULL,
  PRIMARY KEY (hour, trap, country, city)
) STRICT, WITHOUT ROWID;
-- 送り元ごとの件数と、最初に来た時刻・最後に離れた時刻。国と回線の持ち主は、最初に分かったもの。
-- 送り元は source_days と同じ sourceKey（IPv4 はそのまま、IPv6 は /64）で数える。
-- /64 の中でアドレスを変え続けても、1 行にしかならない
CREATE TABLE IF NOT EXISTS rollup_sources (
  source_key TEXT NOT NULL PRIMARY KEY,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL,
  country TEXT,
  as_org TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rollup_sources_country ON rollup_sources (country);
-- 試されたログイン（名前と合言葉）ごとの回数。ログインを試した記録だけ。
-- 番付は回数の多い順に上から読むだけで済むよう、回数の並びの索引を持つ
CREATE TABLE IF NOT EXISTS rollup_logins (
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (username, password)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rollup_logins_count ON rollup_logins (count DESC, username, password);
-- 叩かれたページ（メソッドとページ）ごとの回数。HTTP の罠の記録だけ
CREATE TABLE IF NOT EXISTS rollup_paths (
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (method, path)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rollup_paths_count ON rollup_paths (count DESC, path, method);
-- 行の数の上限（ROLLUP_ROW_LIMITS）に達した集計表に入れられなかった、新しい値の記録の件数。name は集計表の名前。
-- 同じ表の中に「その他」の行を作らないのは、名前も合言葉も空のログインのように、どんな値も本物の記録と重なりうるため
CREATE TABLE IF NOT EXISTS rollup_spill (
  name TEXT NOT NULL PRIMARY KEY,
  count INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`;
