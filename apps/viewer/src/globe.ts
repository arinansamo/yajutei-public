/**
 * 来客の地球儀（攻撃が来た瞬間を地球儀の上で眺める画面）に渡す中身を、記録係の SQLite から読んでまとめる。読むだけで、書き換えない。
 *
 * 数字・国と都市ごとの件数は、消さない集計表（rollup_ で始まる表）から読む。記録係が記録をためるたびに足しているので、
 * 古い生の記録を DB から消しても数字は減らず、記録が何百万件に増えても、開くたびに全部を数え直さずに済む。
 * 「いま来た客」と、一番長く捕まった客は、生の記録（attacks）から読み、除ける送り元（自分たちの試し）を外す。
 * 攻撃元の IP アドレスは伏せずに渡す（来客の地球儀は、持ち主だけが Tailscale の中から見る）。除ける送り元（自分たちの試し）は出さない。
 * 攻撃者が送った文字（ページ・道具の名前など）はそのまま渡すので、画面の側で必ず文字として（エスケープして）出す。
 */
import type { DatabaseSync } from "node:sqlite";
import { PRE_BANNER_INTERVAL_MS, sourceKey } from "@yajutei/shared";
import type { BucketUsageState } from "./bucket.ts";
import { type Label, labelOf } from "./label.ts";
import type { DbUsage } from "./usage.ts";

/** 「いま来た客」に、初めに並べる件数。 */
export const GLOBE_RECENT_SIZE = 100;
/** 地球儀に点を置く都市の数（件数の多い順）。 */
export const GLOBE_CITY_SIZE = 300;
/** ログインの番付に載せる数。 */
export const GLOBE_LOGIN_SIZE = 10;
/** 国や都市の詳しい中身に出す、送り元の数。 */
export const GLOBE_PLACE_SOURCE_SIZE = 10;

/** 日本時間と UTC の差（ミリ秒）。日本には夏時間が無いので、いつも 9 時間。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
/** 1 日（ミリ秒）。 */
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * SSH の時間稼ぎが淫夢語録を送り始めた時間（UTC の 'YYYY-MM-DDTHH'）。
 * 名乗りの前に送る行を、意味の無い文字から淫夢語録に替えた版をサーバーに出したのが 2026-11-30 の UTC 12:27 ごろなので、
 * 次の 1 時間からの分だけを数える。12 時台の束には、替える前の接続が混ざっている。
 * 過ぎた日時を書いたものなので、あとで罠を変えても動かさない。
 */
export const MEME_LINES_SINCE_HOUR = "2026-11-30T13";

/**
 * SSH の時間稼ぎで渡した淫夢語録の、おおよその数。
 * 1 接続は「1 + つないでいた時間 ÷ 待ち時間（切り捨て）」行。集計表には接続ごとの長さが無く切り捨てができないので、
 * 切り捨てで減る分（1 接続あたり平均 0.5 行）を差し引いて見積もる。どの接続にも少なくとも 1 行は届くので、件数を下回らせない。
 * @param connections 接続の数
 * @param heldMs つないでいた長さの合計（ミリ秒）
 * @returns 渡した行の数の見積もり
 */
export function estimateMemeLines(connections: number, heldMs: number): number {
  if (connections <= 0) return 0;
  return Math.max(connections, Math.round(connections * 0.5 + heldMs / PRE_BANNER_INTERVAL_MS));
}

/** 罠ごとの内訳。 */
export type TrapSummary = {
  trap: string;
  /** 件数 */
  count: number;
  /** 捕まえていた長さの合計（ミリ秒） */
  heldMs: number;
};

/** 試されたログインの組 1 つ。 */
export type LoginRank = { username: string; password: string; count: number };

/** 来客の地球儀に出す来客 1 件。 */
export type GlobeVisit = {
  /** 生の記録の番号。LIVE で同じ行の回数が増えたときに、同じ来客だと分かるように渡す */
  id: number;
  /** 来た時刻（ISO 8601、UTC）。繰り返しをまとめた行なら最初の回 */
  startedAt: string;
  trap: string;
  /** 送り元の IP アドレス */
  source: string;
  country: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  /** 回線の持ち主（Google LLC など） */
  asOrg: string | null;
  method: string | null;
  path: string | null;
  userAgent: string | null;
  /** 捕まえていた長さ（ミリ秒）。繰り返しをまとめた行なら全部の回の合計 */
  heldMs: number;
  label: Label;
  /** 繰り返しを 1 行にまとめた回数（最初の 1 回を含む） */
  repeatCount: number;
};

/** 国ごとの数字。 */
export type GlobeCountry = {
  /** 国（ISO 3166-1 の 2 文字） */
  country: string;
  count: number;
  /** 送り元の数（IPv4 はアドレスごと、IPv6 は /64 ごと） */
  sources: number;
  heldMs: number;
  /** 罠ごとの件数 */
  byTrap: Record<string, number>;
};

/** 都市ごとの数字。地球儀の点になる。 */
export type GlobeCity = {
  country: string;
  city: string;
  latitude: number;
  longitude: number;
  count: number;
  heldMs: number;
  byTrap: Record<string, number>;
};

/** 上に出す基本の数字と、満杯メーターと、控えの置き場のメーター。LIVE でも同じ形で送る。 */
export type GlobeStats = {
  /** これまでの来客（上限を超えて数だけ数えた分も含む） */
  total: number;
  /** 今日（日本時間）の来客 */
  today: number;
  /** 来た国の数 */
  countries: number;
  /** 奪った時間の合計（ミリ秒） */
  heldMs: number;
  /** 試されたログインの回数 */
  logins: number;
  /** SSH の時間稼ぎで渡した淫夢語録の、おおよその数（estimateMemeLines） */
  memeLines: number;
  /** 記録の置き場の使い具合。測れなければ null */
  usage: DbUsage | null;
  /** 控えの置き場（Object Storage のバケット）に置いた量を読んだ結果。出さないなら null */
  bucket: BucketUsageState | null;
};

/** 来客の地球儀を開いたときに渡すもの全部。 */
export type GlobeSummary = {
  stats: GlobeStats;
  byTrap: TrapSummary[];
  countries: GlobeCountry[];
  cities: GlobeCity[];
  logins: LoginRank[];
  /** 今日（日本時間）一番長く捕まった客（画面の見出しは「今日のマヌケ」）。まだいなければ null */
  todaysLongest: GlobeVisit | null;
  /** 新しい来客（新しい順に GLOBE_RECENT_SIZE 件まで） */
  recent: GlobeVisit[];
  /** いまある生の記録の、いちばん大きい番号。LIVE の口に渡すと、そのあとの分から送ってもらえる */
  lastId: number;
};

/** 国や都市を押したときに出す、詳しい中身。 */
export type GlobePlace = {
  country: string;
  /** 都市。国全体なら null */
  city: string | null;
  count: number;
  heldMs: number;
  byTrap: Record<string, number>;
  /** 送り元の数。国全体は集計表から、都市は生の記録に残っている分から数える */
  sources: number;
  /** 一番長く捕まった時間（ミリ秒。生の記録に残っている分から）。残っていなければ null */
  longestHeldMs: number | null;
  /** 来た回数の多い送り元。国全体は記録係の sourceKey（IPv4 はアドレス、IPv6 は /64 ごと）、都市は IP アドレス */
  topSources: { source: string; count: number }[];
};

/** 読むときの決まり。 */
export type GlobeOptions = {
  /** 今の時刻。「今日」の境目を決める */
  now: Date;
  /** 生の記録から読む分に出さない送り元（自分たちの試し） */
  excludeSources: readonly string[];
};

/** 1 件ごとの、捕まえていた長さ（ミリ秒）。繰り返しをまとめた行は、2 回目からの分も足す。 */
const HELD_MS =
  "(CAST(round((julianday(ended_at) - julianday(started_at)) * 86400000) AS INTEGER) + repeat_held_ms)";
/** 除ける送り元を外す条件。:excluded には除ける IP アドレスの JSON の配列を渡す。 */
const NOT_EXCLUDED = "source_ip NOT IN (SELECT value FROM json_each(:excluded))";
/** 来客 1 件を読む列。 */
export const VISIT_COLUMNS = `id, started_at, trap, source_ip, country, city, latitude, longitude, as_org,
  ${HELD_MS} AS held_ms, repeat_count,
  json_extract(detail, '$.method') AS method,
  json_extract(detail, '$.path') AS path,
  json_extract(detail, '$.userAgent') AS user_agent,
  coalesce(json_type(detail, '$.login') = 'object', 0) AS tried_login`;

/** VISIT_COLUMNS で読んだ 1 行。 */
export type VisitRow = {
  id: number;
  started_at: string;
  trap: string;
  source_ip: string;
  country: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  as_org: string | null;
  held_ms: number;
  repeat_count: number;
  method: unknown;
  path: unknown;
  user_agent: unknown;
  tried_login: number;
};

/**
 * 基本の数字とメーターを読む。LIVE の口が短い間隔で読むので、集計表だけを読む。
 * @param db 記録係の SQLite
 * @param now 今の時刻
 * @param usage 記録の置き場の使い具合
 * @param bucket 控えの置き場に置いた量を読んだ結果。出さないなら null
 */
export function readGlobeStats(
  db: DatabaseSync,
  now: Date,
  usage: DbUsage | null,
  bucket: BucketUsageState | null = null,
): GlobeStats {
  const { start, end } = jstDayRange(now);
  const totals = db
    .prepare(
      `SELECT coalesce(sum(count), 0) AS total, coalesce(sum(held_ms), 0) AS held_ms,
        count(DISTINCT CASE WHEN country != '' THEN country END) AS countries
      FROM rollup_hours`,
    )
    .get() as { total: number; held_ms: number; countries: number };
  // 日本時間の 0 時は UTC の 15 時ちょうどなので、今日は 1 時間ごとの束のちょうど 24 個ぶんになる
  const today = db
    .prepare("SELECT coalesce(sum(count), 0) AS n FROM rollup_hours WHERE hour >= ? AND hour < ?")
    .get(start.slice(0, 13), end.slice(0, 13)) as { n: number };
  // 番付の表に入りきらなかった分も、試された回数には入れる
  const logins = db
    .prepare(
      `SELECT (SELECT coalesce(sum(count), 0) FROM rollup_logins)
        + (SELECT coalesce(sum(count), 0) FROM rollup_spill WHERE name = 'rollup_logins') AS n`,
    )
    .get() as { n: number };
  const tarpit = db
    .prepare(
      `SELECT coalesce(sum(count), 0) AS n, coalesce(sum(held_ms), 0) AS held_ms FROM rollup_hours
      WHERE trap = 'ssh-tarpit' AND hour >= ?`,
    )
    .get(MEME_LINES_SINCE_HOUR) as { n: number; held_ms: number };
  return {
    total: totals.total,
    today: today.n,
    countries: totals.countries,
    heldMs: totals.held_ms,
    logins: logins.n,
    memeLines: estimateMemeLines(tarpit.n, tarpit.held_ms),
    usage,
    bucket,
  };
}

/**
 * 来客の地球儀を開いたときに渡すものを、1 つの読み取りのまとまりの中で読む。
 * @param db 記録係の SQLite（読むだけ）
 * @param options 今の時刻と、除ける送り元
 * @param usage 記録の置き場の使い具合
 * @param bucket 控えの置き場に置いた量を読んだ結果。出さないなら null
 * @returns まとめた中身。表がまだ無ければ null
 */
export function readGlobeSummary(
  db: DatabaseSync,
  { now, excludeSources }: GlobeOptions,
  usage: DbUsage | null,
  bucket: BucketUsageState | null = null,
): GlobeSummary | null {
  const excluded = JSON.stringify(excludeSources);
  const { start, end } = jstDayRange(now);
  return inReadTransaction(db, () => {
    const stats = readGlobeStats(db, now, usage, bucket);
    const byTrap = db
      .prepare(
        `SELECT trap, sum(count) AS count, sum(held_ms) AS held_ms FROM rollup_hours
        GROUP BY trap ORDER BY count DESC, trap`,
      )
      .all() as { trap: string; count: number; held_ms: number }[];
    const countryRows = db
      .prepare(
        `SELECT country, trap, sum(count) AS count, sum(held_ms) AS held_ms FROM rollup_hours
        WHERE country != '' GROUP BY country, trap`,
      )
      .all() as { country: string; trap: string; count: number; held_ms: number }[];
    const sourcesByCountry = new Map(
      (
        db
          .prepare(
            "SELECT country, count(*) AS n FROM rollup_sources WHERE country IS NOT NULL GROUP BY country",
          )
          .all() as { country: string; n: number }[]
      ).map((row) => [row.country, row.n]),
    );
    // 都市の場所は、その都市の束（時間・罠ごと）の緯度経度を、来客の数で重みを付けて平均する。
    // どの罠の行でも同じ場所になるよう、罠をまたいだ都市全体（PARTITION BY country, city）で平均する
    const cityRows = db
      .prepare(
        `SELECT country, city, trap, sum(count) AS count, sum(held_ms) AS held_ms,
          sum(sum(latitude * count)) OVER place / sum(sum(count)) OVER place AS latitude,
          sum(sum(longitude * count)) OVER place / sum(sum(count)) OVER place AS longitude
        FROM rollup_hours WHERE country != '' AND latitude IS NOT NULL AND longitude IS NOT NULL
        GROUP BY country, city, trap
        WINDOW place AS (PARTITION BY country, city)`,
      )
      .all() as {
      country: string;
      city: string;
      trap: string;
      count: number;
      held_ms: number;
      latitude: number;
      longitude: number;
    }[];
    const logins = db
      .prepare(
        `SELECT username, password, count FROM rollup_logins
        ORDER BY count DESC, username, password LIMIT ${GLOBE_LOGIN_SIZE}`,
      )
      .all() as LoginRank[];
    const recent = db
      .prepare(
        `SELECT ${VISIT_COLUMNS} FROM attacks WHERE ${NOT_EXCLUDED}
        ORDER BY started_at DESC, id DESC LIMIT ${GLOBE_RECENT_SIZE}`,
      )
      .all({ excluded }) as VisitRow[];
    const longest = db
      .prepare(
        `SELECT ${VISIT_COLUMNS} FROM attacks
        WHERE started_at >= :start AND started_at < :end AND ${NOT_EXCLUDED}
        ORDER BY held_ms DESC, id LIMIT 1`,
      )
      .get({ start, end, excluded }) as VisitRow | undefined;
    const { last } = db.prepare("SELECT coalesce(max(id), 0) AS last FROM attacks").get() as {
      last: number;
    };

    const countries = new Map<string, GlobeCountry>();
    for (const row of countryRows) {
      const entry = countries.get(row.country) ?? {
        country: row.country,
        count: 0,
        sources: sourcesByCountry.get(row.country) ?? 0,
        heldMs: 0,
        byTrap: {},
      };
      entry.count += row.count;
      entry.heldMs += row.held_ms;
      entry.byTrap[row.trap] = row.count;
      countries.set(row.country, entry);
    }
    const cities = new Map<string, GlobeCity>();
    for (const row of cityRows) {
      const key = JSON.stringify([row.country, row.city]);
      const entry = cities.get(key) ?? {
        country: row.country,
        city: row.city,
        latitude: row.latitude,
        longitude: row.longitude,
        count: 0,
        heldMs: 0,
        byTrap: {},
      };
      entry.count += row.count;
      entry.heldMs += row.held_ms;
      entry.byTrap[row.trap] = row.count;
      cities.set(key, entry);
    }
    return {
      stats,
      byTrap: byTrap.map((row) => ({ trap: row.trap, count: row.count, heldMs: row.held_ms })),
      countries: [...countries.values()].sort(byCountThenName((c) => c.country)),
      cities: [...cities.values()]
        .sort(byCountThenName((c) => `${c.country} ${c.city}`))
        .slice(0, GLOBE_CITY_SIZE),
      logins: logins.map((row) => ({
        username: row.username,
        password: row.password,
        count: row.count,
      })),
      todaysLongest: longest === undefined ? null : toVisit(longest),
      recent: recent.map(toVisit),
      lastId: last,
    };
  });
}

/**
 * 国や都市を押したときの、詳しい中身を読む。
 * @param db 記録係の SQLite（読むだけ）
 * @param place 国（ISO 3166-1 の 2 文字）と、都市（国全体なら null）
 * @param excludeSources 生の記録から読む分に出さない送り元
 * @returns 詳しい中身。表がまだ無ければ null
 */
export function readGlobePlace(
  db: DatabaseSync,
  place: { country: string; city: string | null },
  excludeSources: readonly string[],
): GlobePlace | null {
  const excluded = JSON.stringify(excludeSources);
  const { country, city } = place;
  // 都市を選んだときだけ、都市でも絞る（:city が NULL なら国全体）
  const cityFilter = "(:city IS NULL OR city = :city)";
  return inReadTransaction(db, () => {
    const traps = db
      .prepare(
        `SELECT trap, sum(count) AS count, sum(held_ms) AS held_ms FROM rollup_hours
        WHERE country = :country AND ${cityFilter} GROUP BY trap`,
      )
      .all({ country, city }) as { trap: string; count: number; held_ms: number }[];
    const longest = db
      .prepare(
        `SELECT max(${HELD_MS}) AS n FROM attacks
        WHERE country = :country AND ${cityFilter} AND ${NOT_EXCLUDED}`,
      )
      .get({ country, city, excluded }) as { n: number | null };
    let sources: number;
    let topSources: { source: string; count: number }[];
    if (city === null) {
      // 国全体は、消さない送り元ごとの表から（送り元の国は、最初に分かった国）
      ({ n: sources } = db
        .prepare("SELECT count(*) AS n FROM rollup_sources WHERE country = ?")
        .get(country) as { n: number });
      topSources = (
        db
          .prepare(
            `SELECT source_key, count FROM rollup_sources WHERE country = ?
            ORDER BY count DESC, source_key LIMIT ${GLOBE_PLACE_SOURCE_SIZE}`,
          )
          .all(country) as { source_key: string; count: number }[]
      ).map((row) => ({ source: row.source_key, count: row.count }));
    } else {
      // 都市ごとの送り元の表は無いので、生の記録に残っている分から数える
      const rows = db
        .prepare(
          `SELECT source_ip, sum(repeat_count) AS count FROM attacks
          WHERE country = :country AND city = :city AND ${NOT_EXCLUDED}
          GROUP BY source_ip ORDER BY count DESC, source_ip`,
        )
        .all({ country, city, excluded }) as { source_ip: string; count: number }[];
      sources = new Set(rows.map((row) => sourceKey(row.source_ip))).size;
      topSources = rows
        .slice(0, GLOBE_PLACE_SOURCE_SIZE)
        .map((row) => ({ source: row.source_ip, count: row.count }));
    }
    const byTrap: Record<string, number> = {};
    let count = 0;
    let heldMs = 0;
    for (const row of traps) {
      byTrap[row.trap] = row.count;
      count += row.count;
      heldMs += row.held_ms;
    }
    return { country, city, count, heldMs, byTrap, sources, longestHeldMs: longest.n, topSources };
  });
}

/**
 * 生の記録の 1 行を、来客の地球儀に出す来客にする。
 * @param row VISIT_COLUMNS で読んだ 1 行
 */
export function toVisit(row: VisitRow): GlobeVisit {
  const method = textOf(row.method);
  const path = textOf(row.path);
  return {
    id: row.id,
    startedAt: row.started_at,
    trap: row.trap,
    source: row.source_ip,
    country: row.country,
    city: row.city,
    latitude: row.latitude,
    longitude: row.longitude,
    asOrg: row.as_org,
    method,
    path,
    userAgent: textOf(row.user_agent),
    heldMs: row.held_ms,
    label: labelOf({ method, path, triedLogin: row.tried_login === 1 }),
    repeatCount: row.repeat_count,
  };
}

/**
 * 読み取りのまとまりの中で読む。数字どうしが食い違わないようにし、読み終えたらすぐ閉じる（記録係のチェックポイントを止めない）。
 * @param db 記録係の SQLite
 * @param read 読む中身
 * @returns 読んだもの。表がまだ無ければ null
 */
function inReadTransaction<T>(db: DatabaseSync, read: () => T): T | null {
  db.exec("BEGIN");
  try {
    const result = read();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    // 記録係がまだ表を作っていないときは「まだ来客なし」にする
    if (error instanceof Error && /no such table/.test(error.message)) return null;
    throw error;
  }
}

/**
 * 件数の多い順、同じなら名前の順に並べる比べ方。
 * @param nameOf 並びを決める名前
 */
function byCountThenName<T extends { count: number }>(nameOf: (item: T) => string) {
  return (a: T, b: T) => b.count - a.count || (nameOf(a) < nameOf(b) ? -1 : 1);
}

/**
 * JSON から取り出した値を、文字列か null にそろえる。
 * @param value json_extract の結果
 */
function textOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

/**
 * 日本時間の「今日」の始まりと終わりを、記録と同じ UTC の ISO 8601 で出す。
 * @param now 今の時刻
 * @returns 今日の 0 時（日本時間）と、明日の 0 時（日本時間）
 */
export function jstDayRange(now: Date): { start: string; end: string } {
  const startMs = Math.floor((now.getTime() + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + DAY_MS).toISOString(),
  };
}
