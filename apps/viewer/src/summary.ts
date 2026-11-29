/**
 * 記録係の SQLite を読んで、来客名簿のページに出す数字・番付・一覧をまとめる。読むだけで、書き換えない。
 */
import type { DatabaseSync } from "node:sqlite";
import { IpAddressSchema, sourceKey } from "@yajutei/shared";
import { type Label, labelOf } from "./label.ts";

/** 番付に載せる数。 */
export const RANKING_SIZE = 20;
/** 新しい来客の一覧に載せる数。 */
export const RECENT_SIZE = 50;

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

/** よく叩かれたページ 1 つ。 */
export type PathRank = { method: string; path: string; count: number };

/** 来た国 1 つ。 */
export type CountryRank = {
  /** 国（ISO 3166-1 の 2 文字） */
  country: string;
  /** 件数 */
  count: number;
  /** 送り元（IP アドレス）の数 */
  sources: number;
};

/** 新しい来客 1 件。 */
export type Visit = {
  /** 来た時刻（ISO 8601、UTC） */
  startedAt: string;
  trap: string;
  sourceIp: string;
  /** 送り元の国（ISO 3166-1 の 2 文字）。割り出せなかったか、住所録を入れる前の記録なら null */
  country: string | null;
  /** 送り元の回線の持ち主（Google LLC など）。割り出せなければ null */
  asOrg: string | null;
  /** HTTP のメソッド。HTTP でない罠なら null */
  method: string | null;
  /** 叩いたページ。HTTP でない罠なら null */
  path: string | null;
  /** 道具の名前（User-Agent）。名乗らなかったか、HTTP でない罠なら null */
  userAgent: string | null;
  /** 捕まえていた長さ（ミリ秒） */
  heldMs: number;
  label: Label;
};

/** 来客名簿のページに出すもの全部。 */
export type Summary = {
  /** これまでの件数（中身ごとためた分） */
  total: number;
  /** 今日（日本時間）の件数 */
  today: number;
  /** 来た送り元（IP アドレス）の数 */
  sources: number;
  /** 奪った時間の合計（ミリ秒） */
  heldMs: number;
  /** 罠ごとの内訳（件数の多い順） */
  byTrap: TrapSummary[];
  /** 同じ送り元の 1 日の上限を超えたので、中身を捨てて数だけ数えた件数 */
  overflowCounted: number;
  /** 試されたログインの番付 */
  logins: LoginRank[];
  /** よく叩かれたページの番付 */
  paths: PathRank[];
  /** 来た国の番付（国の分かる記録だけ） */
  countries: CountryRank[];
  /** 新しい来客の一覧（新しい順） */
  recent: Visit[];
};

/** readSummary の決まり。 */
export type SummaryOptions = {
  /** 今の時刻。「今日」の境目を決める */
  now: Date;
  /** 数えない送り元の IP アドレス（parseExcludeSources で書き方をそろえたもの） */
  excludeSources: readonly string[];
};

/** 日本時間と UTC の差（ミリ秒）。日本には夏時間が無いので、いつも 9 時間。 */
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 1 件ごとの、捕まえていた長さ（ミリ秒、整数）を出す SQL の式。ミリ秒にそろえてから足すので、合計に端数の誤差がたまらない。 */
const HELD_MS = "CAST(round((julianday(ended_at) - julianday(started_at)) * 86400000) AS INTEGER)";
/** 除ける送り元を外す条件。? には除ける IP アドレスの JSON の配列を渡す。 */
const NOT_EXCLUDED = "source_ip NOT IN (SELECT value FROM json_each(?))";

/**
 * 来客名簿に出すものを、DB から読んでまとめる。
 * 数字どうしが食い違わないよう、全部を 1 つの読み取りのまとまりの中で読む（読み取りは短く済ませ、記録係のチェックポイントを止めない）。
 * @param db 記録係の SQLite（読むだけ）
 * @param options 今の時刻と、除ける送り元
 * @returns まとめた中身。表がまだ無ければ null
 */
export function readSummary(
  db: DatabaseSync,
  { now, excludeSources }: SummaryOptions,
): Summary | null {
  const excluded = JSON.stringify(excludeSources);
  // 上限を超えた分の表は、送り元の IP ではなく sourceKey（IPv6 は /64）で数えているので、同じ形にして除ける
  const excludedKeys = JSON.stringify([...new Set(excludeSources.map(sourceKey))]);
  const { start, end } = jstDayRange(now);

  db.exec("BEGIN");
  try {
    const totals = db
      .prepare(
        `SELECT count(*) AS total, count(DISTINCT source_ip) AS sources,
          coalesce(sum(${HELD_MS}), 0) AS held_ms
        FROM attacks WHERE ${NOT_EXCLUDED}`,
      )
      .get(excluded) as { total: number; sources: number; held_ms: number };
    const today = db
      .prepare(
        `SELECT count(*) AS n FROM attacks
        WHERE started_at >= ? AND started_at < ? AND ${NOT_EXCLUDED}`,
      )
      .get(start, end, excluded) as { n: number };
    const byTrap = db
      .prepare(
        `SELECT trap, count(*) AS count, coalesce(sum(${HELD_MS}), 0) AS held_ms
        FROM attacks WHERE ${NOT_EXCLUDED}
        GROUP BY trap ORDER BY count DESC, trap`,
      )
      .all(excluded) as { trap: string; count: number; held_ms: number }[];
    const overflow = db
      .prepare(
        `SELECT coalesce(sum(counted), 0) AS n FROM source_days
        WHERE source_key NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(excludedKeys) as { n: number };
    const logins = db
      .prepare(
        `SELECT json_extract(detail, '$.login.username') AS username,
          json_extract(detail, '$.login.password') AS password, count(*) AS count
        FROM attacks WHERE json_type(detail, '$.login') = 'object' AND ${NOT_EXCLUDED}
        GROUP BY username, password ORDER BY count DESC, username, password LIMIT ${RANKING_SIZE}`,
      )
      .all(excluded) as { username: unknown; password: unknown; count: number }[];
    const paths = db
      .prepare(
        `SELECT json_extract(detail, '$.method') AS method,
          json_extract(detail, '$.path') AS path, count(*) AS count
        FROM attacks WHERE json_type(detail, '$.path') = 'text' AND ${NOT_EXCLUDED}
        GROUP BY method, path ORDER BY count DESC, path, method LIMIT ${RANKING_SIZE}`,
      )
      .all(excluded) as { method: unknown; path: unknown; count: number }[];
    const countries = db
      .prepare(
        `SELECT country, count(*) AS count, count(DISTINCT source_ip) AS sources
        FROM attacks WHERE country IS NOT NULL AND ${NOT_EXCLUDED}
        GROUP BY country ORDER BY count DESC, country LIMIT ${RANKING_SIZE}`,
      )
      .all(excluded) as { country: string; count: number; sources: number }[];
    const recent = db
      .prepare(
        `SELECT started_at, trap, source_ip, country, as_org, ${HELD_MS} AS held_ms,
          json_extract(detail, '$.method') AS method,
          json_extract(detail, '$.path') AS path,
          json_extract(detail, '$.userAgent') AS user_agent,
          coalesce(json_type(detail, '$.login') = 'object', 0) AS tried_login
        FROM attacks WHERE ${NOT_EXCLUDED}
        ORDER BY started_at DESC, id DESC LIMIT ${RECENT_SIZE}`,
      )
      .all(excluded) as {
      started_at: string;
      trap: string;
      source_ip: string;
      country: string | null;
      as_org: string | null;
      held_ms: number;
      method: unknown;
      path: unknown;
      user_agent: unknown;
      tried_login: number;
    }[];
    db.exec("COMMIT");

    return {
      total: totals.total,
      today: today.n,
      sources: totals.sources,
      heldMs: totals.held_ms,
      byTrap: byTrap.map((row) => ({ trap: row.trap, count: row.count, heldMs: row.held_ms })),
      overflowCounted: overflow.n,
      logins: logins.map((row) => ({
        username: textOf(row.username) ?? "",
        password: textOf(row.password) ?? "",
        count: row.count,
      })),
      paths: paths.map((row) => ({
        method: textOf(row.method) ?? "",
        path: textOf(row.path) ?? "",
        count: row.count,
      })),
      countries: countries.map((row) => ({
        country: row.country,
        count: row.count,
        sources: row.sources,
      })),
      recent: recent.map((row) => {
        const method = textOf(row.method);
        const path = textOf(row.path);
        return {
          startedAt: row.started_at,
          trap: row.trap,
          sourceIp: row.source_ip,
          country: row.country,
          asOrg: row.as_org,
          method,
          path,
          userAgent: textOf(row.user_agent),
          heldMs: row.held_ms,
          label: labelOf({ method, path, triedLogin: row.tried_login === 1 }),
        };
      }),
    };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    // 記録係がまだ一度も動いておらず、表が無いときは「まだ来客なし」にする
    if (error instanceof Error && /no such table/.test(error.message)) return null;
    throw error;
  }
}

/**
 * JSON から取り出した値を、文字列か null にそろえる。記録係は文字列しか入れないが、念のため型を確かめる。
 * @param value json_extract の結果
 * @returns 文字列なら文字列、null か無ければ null、それ以外は文字列に直したもの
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

/**
 * 除ける送り元の指定（カンマ区切りの IP アドレス）を読み、記録と同じ書き方にそろえる。
 * 書き間違いがあると自分たちの試しの分が数えられてしまうので、読めないものがあれば止める。
 * @param value 環境変数 VIEWER_EXCLUDE_SOURCES の中身。無ければ undefined
 * @returns そろえた IP アドレスの一覧
 * @throws IP アドレスとして読めないものがあったとき
 */
export function parseExcludeSources(value: string | undefined): string[] {
  if (value === undefined) return [];
  const result: string[] = [];
  for (const item of value.split(",")) {
    const trimmed = item.trim();
    if (trimmed === "") continue;
    const parsed = IpAddressSchema.safeParse(trimmed);
    if (!parsed.success)
      throw new Error(`除ける送り元に、IP アドレスでないものがあります: ${trimmed}`);
    result.push(parsed.data);
  }
  return [...new Set(result)];
}
