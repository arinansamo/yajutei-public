/**
 * 記録係の SQLite を読んで、来客名簿のページに出す数字・番付・一覧をまとめる。読むだけで、書き換えない。
 *
 * 数字と番付は、記録係が記録をためるたびに足している、消さない集計表（rollup_ で始まる表）から読む。
 * 古い生の記録を DB から消しても数字は減らず、記録が何百万件に増えても、開くたびに全部を数え直さずに済む。
 * 自分たちの試しの分は、記録係が集計表に入れていない（記録係の EXCLUDE_SOURCES）。
 * 「新しい来客」の一覧だけは生の記録（attacks）の新しい分を読むので、そこではここでも除ける送り元を外す。
 */
import type { DatabaseSync } from "node:sqlite";
import { sourceKey } from "@yajutei/shared";
import { type Label, labelOf } from "./label.ts";

/** 番付に載せる数。 */
export const RANKING_SIZE = 20;
/** 新しい来客の一覧に載せる数。 */
export const RECENT_SIZE = 100;
/** 総数の上限に届いた日を、新しい順にいくつまで出すか。 */
export const CAPPED_DAYS_SIZE = 10;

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
  /** 捕まえていた長さ（ミリ秒）。繰り返しをまとめた行なら、全部の回の合計 */
  heldMs: number;
  label: Label;
  /** 同じ攻撃の繰り返しを 1 行にまとめた回数（最初の 1 回を含む）。まとめていなければ 1 */
  repeatCount: number;
  /** 繰り返しをまとめた行の、最後の 1 回の相手が離れた時刻（ISO 8601、UTC）。1 回だけなら null */
  lastEndedAt: string | null;
};

/** 1 日に中身ごとためる総数の上限に届いた日 1 つ。 */
export type CappedDay = {
  /** 日（UTC の YYYY-MM-DD） */
  day: string;
  /**
   * 総数の上限を超えたので、中身を捨てて数だけ数えた件数。
   * 総数の上限は DB を守るためのものなので、除ける送り元（自分たちの試し）の分も入る。
   * そのため、除ける送り元を外した overflowCounted とは合わないことがある
   */
  counted: number;
};

/**
 * 来客名簿のページに出すもの全部。
 * 件数と奪った時間（total・today・heldMs・byTrap・countries の件数）は、上限を超えて中身を捨て、
 * 数だけ数えた記録も含む。送り元の数・番付・新しい来客の一覧は、中身ごとためた記録だけから出す。
 */
export type Summary = {
  /** これまでの件数（上限を超えて数だけ数えた分も含む） */
  total: number;
  /** 今日（日本時間）の件数（上限を超えて数だけ数えた分も含む） */
  today: number;
  /** 来た送り元の数。IPv4 はアドレスごと、IPv6 は /64 ごとに 1 つと数える（記録係の sourceKey） */
  sources: number;
  /** 奪った時間の合計（ミリ秒。上限を超えて数だけ数えた分も含む） */
  heldMs: number;
  /** 罠ごとの内訳（件数の多い順） */
  byTrap: TrapSummary[];
  /** 1 日の上限（同じ送り元の上限か、総数の上限）を超えたので、中身を捨てて数だけ数えた件数 */
  overflowCounted: number;
  /** 試されたログインの番付 */
  logins: LoginRank[];
  /** よく叩かれたページの番付 */
  paths: PathRank[];
  /** 来た国の番付（国の分かる記録だけ） */
  countries: CountryRank[];
  /**
   * 集計表が行の数の上限に達したので、新しい値として入れられなかった記録の件数。
   * sources は送り元の数に、logins と paths は番付に入っていない分
   */
  spilled: { sources: number; logins: number; paths: number };
  /** 1 日に中身ごとためる総数の上限に届いた日（新しい順に CAPPED_DAYS_SIZE まで）。届いた日が無ければ空 */
  cappedDays: CappedDay[];
  /**
   * DB の使い具合が線（記録係の RAW_STOP_RATIO）を超えていたので、中身を捨てて数だけ数えた件数と、最後にそうなった日（UTC）。
   * DB を守るためのものなので、総数の上限と同じく、除ける送り元（自分たちの試し）の分も入る。一度も無ければ 0 と null
   */
  usageStopped: { counted: number; lastDay: string | null };
  /** 新しい来客の一覧（新しい順） */
  recent: Visit[];
};

/** readSummary の決まり。 */
export type SummaryOptions = {
  /** 今の時刻。「今日」の境目を決める */
  now: Date;
  /**
   * 一覧に出さない送り元の IP アドレス（parseExcludeSources で書き方をそろえたもの）。
   * 「新しい来客」の一覧と、上限を超えて数だけ数えた件数から外す。ほかの数字は、記録係が集計表に入れる前に外している
   */
  excludeSources: readonly string[];
};

/** 日本時間と UTC の差（ミリ秒）。日本には夏時間が無いので、いつも 9 時間。 */
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 1 件ごとの、捕まえていた長さ（ミリ秒、整数）を出す SQL の式。記録係が集計表に足すときと同じ丸め方にする。 */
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
        "SELECT coalesce(sum(count), 0) AS total, coalesce(sum(held_ms), 0) AS held_ms FROM rollup_hours",
      )
      .get() as { total: number; held_ms: number };
    const sources = db.prepare("SELECT count(*) AS n FROM rollup_sources").get() as { n: number };
    // 日本時間の 0 時は UTC の 15 時ちょうどなので、今日は 1 時間ごとの束のちょうど 24 個ぶんになる
    const today = db
      .prepare("SELECT coalesce(sum(count), 0) AS n FROM rollup_hours WHERE hour >= ? AND hour < ?")
      .get(start.slice(0, 13), end.slice(0, 13)) as { n: number };
    const byTrap = db
      .prepare(
        `SELECT trap, sum(count) AS n, sum(held_ms) AS held_ms FROM rollup_hours
        GROUP BY trap ORDER BY n DESC, trap`,
      )
      .all() as { trap: string; n: number; held_ms: number }[];
    const overflow = db
      .prepare(
        `SELECT coalesce(sum(counted), 0) AS n FROM source_days
        WHERE source_key NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(excludedKeys) as { n: number };
    const logins = db
      .prepare(
        `SELECT username, password, count FROM rollup_logins
        ORDER BY count DESC, username, password LIMIT ${RANKING_SIZE}`,
      )
      .all() as LoginRank[];
    const paths = db
      .prepare(
        `SELECT method, path, count FROM rollup_paths
        ORDER BY count DESC, path, method LIMIT ${RANKING_SIZE}`,
      )
      .all() as PathRank[];
    // 件数は 1 時間ごとの束から、送り元の数は送り元ごとの表（送り元の国は、最初に分かった国）から数える
    const countries = db
      .prepare(
        `SELECT country, hours.n AS count, coalesce(per_source.n, 0) AS sources
        FROM (SELECT country, sum(count) AS n FROM rollup_hours WHERE country != '' GROUP BY country) AS hours
        LEFT JOIN (SELECT country, count(*) AS n FROM rollup_sources WHERE country IS NOT NULL GROUP BY country) AS per_source
          USING (country)
        ORDER BY count DESC, country LIMIT ${RANKING_SIZE}`,
      )
      .all() as CountryRank[];
    const spill = new Map(
      (
        db.prepare("SELECT name, count FROM rollup_spill").all() as {
          name: string;
          count: number;
        }[]
      ).map((row) => [row.name, row.count]),
    );
    // over_usage の列は、前からある DB には記録係が開くときに足す。名簿はそのあとに読み始める前提
    // （docker/compose.yaml の viewer の depends_on: recorder: service_healthy）なので、列の有無は見ない。
    // 名簿だけを新しくして記録係を古いまま動かすと、ここで失敗する。更新は記録係と名簿を一緒に上げる
    const usageStopped = db
      .prepare(
        `SELECT coalesce(sum(over_usage), 0) AS counted,
          max(CASE WHEN over_usage > 0 THEN day END) AS last_day
        FROM daily_totals`,
      )
      .get() as { counted: number; last_day: string | null };
    const cappedDays = db
      .prepare(
        `SELECT day, over_total AS counted FROM daily_totals WHERE over_total > 0
        ORDER BY day DESC LIMIT ${CAPPED_DAYS_SIZE}`,
      )
      .all() as CappedDay[];
    const recent = db
      .prepare(
        `SELECT started_at, trap, source_ip, country, as_org, ${HELD_MS} + repeat_held_ms AS held_ms,
          repeat_count, last_ended_at,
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
      repeat_count: number;
      last_ended_at: string | null;
      method: unknown;
      path: unknown;
      user_agent: unknown;
      tried_login: number;
    }[];
    db.exec("COMMIT");

    return {
      total: totals.total,
      today: today.n,
      sources: sources.n,
      heldMs: totals.held_ms,
      byTrap: byTrap.map((row) => ({ trap: row.trap, count: row.n, heldMs: row.held_ms })),
      overflowCounted: overflow.n,
      logins: logins.map((row) => ({
        username: row.username,
        password: row.password,
        count: row.count,
      })),
      paths: paths.map((row) => ({ method: row.method, path: row.path, count: row.count })),
      cappedDays: cappedDays.map((row) => ({ day: row.day, counted: row.counted })),
      usageStopped: { counted: usageStopped.counted, lastDay: usageStopped.last_day },
      spilled: {
        sources: spill.get("rollup_sources") ?? 0,
        logins: spill.get("rollup_logins") ?? 0,
        paths: spill.get("rollup_paths") ?? 0,
      },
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
          repeatCount: row.repeat_count,
          lastEndedAt: row.last_ended_at,
        };
      }),
    };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    // 記録係がまだ一度も動いておらず表が無いとき、前からある DB に記録係がまだ集計表を作っていないときは「まだ来客なし」にする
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
