/**
 * 消さない集計表（rollup_ で始まる表。形は db-schema.ts）に、記録を足す。
 *
 * 記録係は、attacks に 1 件ためるたびに、同じまとまりの中でここから足す（add）。
 * 上限を超えて中身を捨て、件数だけ数えた記録は、rollup_hours にだけ足す（addCountOnly）。
 * 前からある DB に集計表が無いときは、今ある attacks から数え直して入れる（backfillRollups）。
 * どちらも同じ createRollupWriter を通すので、ためるときに足した分と、あとから数え直した分とで数え方が食い違わない。
 */
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import {
  type LimitedRollupTable,
  ROLLUP_ROW_LIMITS,
  ROLLUP_TABLES,
  type RollupTable,
} from "./db-schema.ts";
import { isTypedPassword, isTypedUsername } from "./login-text.ts";
import { sourceKey } from "./source-key.ts";

/** 集計表に足す、記録 1 件ぶんの値。attacks の 1 行と同じ中身。 */
export type RollupEntry = {
  trap: string;
  /** 攻撃を受け始めた時刻（ミリ秒まで書いた UTC の ISO 8601） */
  startedAt: string;
  /** 相手が離れた時刻（同じ書き方）。startedAt との差が奪った時間になる */
  endedAt: string;
  /** 書き方をそろえた IP アドレス */
  sourceIp: string;
  /** 攻撃元の場所。割り出せなかったものは null */
  country: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  asOrg: string | null;
  /** 罠ごとの項目（attacks の detail）。ログインの組と叩いたページは、ここから読む */
  detail: Readonly<Record<string, unknown>>;
  /**
   * 繰り返しを 1 行にまとめた生の記録から数え直すときの、まとめた回数など。無ければ 1 回だけ。
   * まとめた行は、同じ送り元・同じ罠・同じ時間・同じ中身なので、どの集計表でも同じ行にまとめて足せる
   */
  repeat?: {
    /** 回数（最初の 1 回を含む） */
    count: number;
    /** 2 回目からの分の、捕まえていた長さの合計（ミリ秒） */
    heldMs: number;
    /** 最後の 1 回の、相手が離れた時刻 */
    lastEndedAt: string;
  };
};

/** 集計表に足す口。 */
export type RollupWriter = {
  /**
   * 記録 1 件を、集計表に足す。除ける送り元の記録なら何もしない。
   * @returns 足したら true、除ける送り元だったので足さなかったら false
   */
  add: (entry: RollupEntry) => boolean;
  /**
   * 上限を超えて中身を捨て、件数だけ数えた記録 1 件を、rollup_hours にだけ足す（件数と奪った時間）。
   * 送り元・ログイン・ページの集計表には足さない。除ける送り元の記録なら何もしない。
   * @returns 足したら true、除ける送り元だったので足さなかったら false
   */
  addCountOnly: (entry: RollupEntry) => boolean;
};

/** createRollupWriter と backfillRollups の決まり。 */
export type RollupOptions = {
  /**
   * 集計に入れない送り元（parseExcludeSources で書き方をそろえた IP アドレス）。自分たちの試しの分など。
   * /64 にまとめる前の IP アドレスそのもので比べる
   */
  excludeSources?: readonly string[];
  /** 足す集計表。既定はすべて。前からある DB に一部の表だけ無いとき、その表だけを数え直すのに使う */
  tables?: readonly RollupTable[];
  /** 行の数の上限。既定は ROLLUP_ROW_LIMITS。テストで小さくする */
  rowLimits?: Readonly<Record<LimitedRollupTable, number>>;
};

/** 名前つきの引数。 */
type Params = Record<string, SQLInputValue>;

/**
 * 1 件ごとの、捕まえていた長さ（ミリ秒、整数）を出す SQL の式。
 * 来客名簿の「新しい来客」の一覧と同じ丸め方にして、合計と 1 件ずつの値が食い違わないようにする。
 */
const HELD_MS =
  "CAST(round((julianday(:ended_at) - julianday(:started_at)) * 86400000) AS INTEGER)";

/**
 * 集計表ごとの、前からある行に足す SQL・新しい行を作る SQL・その引数の作り方。足さない記録なら引数は null。
 * 足すのと作るのを分けるのは、行の数の上限に達した表で、新しい行だけを作らずに済ませるため。
 * 2 つの SQL は、同じ名前の引数を全部使う（node:sqlite は、使わない名前の引数を渡すと失敗する）。
 */
const ROLLUPS: {
  readonly [T in RollupTable]: {
    update: string;
    insert: string;
    params: (entry: RollupEntry) => Params | null;
  };
} = {
  rollup_hours: {
    update: `UPDATE rollup_hours SET
        count = count + :n,
        held_ms = held_ms + ${HELD_MS} + :extra_held_ms,
        latitude = coalesce(latitude, :latitude),
        longitude = coalesce(longitude, :longitude)
      WHERE hour = :hour AND trap = :trap AND country = :country AND city = :city`,
    insert: `INSERT INTO rollup_hours (hour, trap, country, city, latitude, longitude, count, held_ms)
      VALUES (:hour, :trap, :country, :city, :latitude, :longitude, :n, ${HELD_MS} + :extra_held_ms)`,
    params: (entry) => ({
      // 時刻の先頭 13 文字（'YYYY-MM-DDTHH'）が、UTC の 1 時間の束になる
      hour: entry.startedAt.slice(0, 13),
      trap: entry.trap,
      country: entry.country ?? "",
      city: entry.city ?? "",
      latitude: entry.latitude,
      longitude: entry.longitude,
      started_at: entry.startedAt,
      ended_at: entry.endedAt,
      n: timesOf(entry),
      extra_held_ms: entry.repeat?.heldMs ?? 0,
    }),
  },
  rollup_sources: {
    update: `UPDATE rollup_sources SET
        first_at = min(first_at, :started_at),
        last_at = max(last_at, :last_at),
        count = count + :n,
        country = coalesce(country, :country),
        as_org = coalesce(as_org, :as_org)
      WHERE source_key = :source_key`,
    insert: `INSERT INTO rollup_sources (source_key, first_at, last_at, count, country, as_org)
      VALUES (:source_key, :started_at, :last_at, :n, :country, :as_org)`,
    params: (entry) => ({
      source_key: sourceKey(entry.sourceIp),
      started_at: entry.startedAt,
      last_at: entry.repeat?.lastEndedAt ?? entry.endedAt,
      n: timesOf(entry),
      country: entry.country,
      as_org: entry.asOrg,
    }),
  },
  rollup_logins: {
    update:
      "UPDATE rollup_logins SET count = count + :n WHERE username = :username AND password = :password",
    insert:
      "INSERT INTO rollup_logins (username, password, count) VALUES (:username, :password, :n)",
    params: (entry) => {
      const { login } = entry.detail;
      // ログインの組（{ username, password }）のある記録だけ数える
      if (typeof login !== "object" || login === null || Array.isArray(login)) return null;
      const { username, password } = login as Record<string, unknown>;
      const fields = { username: textOf(username), password: textOf(password) };
      // Telnet の罠では、ログインのつもりで打たれた文字でないもの（TLS の挨拶や HTTP のリクエストが組み合わせに見えたもの）は数えない。
      // 罠が受け取る前に弾くのと同じ決まりにして、前の記録から数え直したときにも戻ってこないようにする。
      // WordPress の罠のログインは、フォームの欄を読み解いた値で、制御文字を含んでも送られた組み合わせそのものなので、弾かない
      if (
        entry.trap === "telnet" &&
        (!isTypedUsername(fields.username) || !isTypedPassword(fields.password))
      )
        return null;
      return { ...fields, n: timesOf(entry) };
    },
  },
  rollup_paths: {
    update: "UPDATE rollup_paths SET count = count + :n WHERE method = :method AND path = :path",
    insert: "INSERT INTO rollup_paths (method, path, count) VALUES (:method, :path, :n)",
    params: (entry) => {
      const { method, path } = entry.detail;
      // 叩いたページのある記録（HTTP の罠）だけ数える
      return typeof path === "string" ? { method: textOf(method), path, n: timesOf(entry) } : null;
    },
  },
};

/** 1 つの集計表に足すための、用意した SQL と、行の数の上限。 */
type Prepared = {
  update: StatementSync;
  insert: StatementSync;
  params: (entry: RollupEntry) => Params | null;
  /** 行の数の上限。上限の無い表なら null */
  limit: number | null;
  /** 今の行の数（上限のある表だけ。作るときに一度だけ数え、あとは行を作るたびに足す） */
  rows: number;
};

/**
 * 集計表に足す口を作る。書き込みのまとまり（BEGIN から COMMIT）は、呼ぶ側が受け持つ。
 *
 * 上限のある表の行の数は、作るときに一度だけ数え、あとは覚えておいた数に足していく（ためるたびに表を数えない）。
 * 書き込みのまとまりが取り消されたときは、覚えた数のほうが実際より多くなるが、上限に早めに達するだけで害は無い。
 * 書き手は記録係ひとりだけなので、ほかから行が増えることは無い。
 * @param db 記録係の SQLite（集計表はもう作ってあること）
 * @param options 除ける送り元・足す集計表・行の数の上限
 * @returns 集計表に足す口
 */
export function createRollupWriter(
  db: DatabaseSync,
  {
    excludeSources = [],
    tables = ROLLUP_TABLES,
    rowLimits = ROLLUP_ROW_LIMITS,
  }: RollupOptions = {},
): RollupWriter {
  const excluded = new Set(excludeSources);
  const spill = db.prepare(`INSERT INTO rollup_spill (name, count) VALUES (?, ?)
    ON CONFLICT (name) DO UPDATE SET count = count + excluded.count`);
  const prepared = tables.map((table): [RollupTable, Prepared] => {
    const limit = table in rowLimits ? rowLimits[table as LimitedRollupTable] : null;
    const rows =
      limit === null
        ? 0
        : (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    const { update, insert, params } = ROLLUPS[table];
    return [table, { update: db.prepare(update), insert: db.prepare(insert), params, limit, rows }];
  });
  /** 中身を捨てた記録も足す表（件数と奪った時間だけで済み、中身が要らない表）。 */
  const countOnly = prepared.filter(([table]) => table === "rollup_hours");
  /**
   * 記録 1 件を、選んだ集計表に足す。
   * @param entry 記録
   * @param targets 足す集計表
   * @returns 足したら true、除ける送り元だったので足さなかったら false
   */
  function addTo(entry: RollupEntry, targets: readonly [RollupTable, Prepared][]): boolean {
    if (excluded.has(entry.sourceIp)) return false;
    for (const [table, rollup] of targets) {
      const params = rollup.params(entry);
      if (params === null) continue;
      // 前からある行なら足して終わり
      if (rollup.update.run(params).changes > 0) continue;
      if (rollup.limit !== null && rollup.rows >= rollup.limit) {
        // 上限に達していたら新しい行は作らず、入れられなかった件数だけ数える
        spill.run(table, timesOf(entry));
        continue;
      }
      rollup.insert.run(params);
      rollup.rows++;
    }
    return true;
  }
  return {
    add: (entry) => addTo(entry, prepared),
    addCountOnly: (entry) => addTo(entry, countOnly),
  };
}

/** backfillRollups の結果。 */
export type BackfillResult = {
  /** 集計表に足した記録の件数（まとめた行は回数ぶん。除ける送り元の分は数えない） */
  added: number;
  /** detail が JSON のオブジェクトとして読めず、飛ばした記録の件数 */
  skipped: number;
  /** 飛ばした記録のうち、いちばん古いものの番号（attacks の id）。飛ばしていなければ null */
  firstSkippedId: number | null;
};

/**
 * 今ある attacks の記録を、古い順に全部、集計表に足す。前からある DB に集計表を作ったときに、一度だけ使う。
 * 二度流すと二重に数えるので、集計表を作ったのと同じまとまりの中で呼ぶこと（途中で失敗したら、表ごと無かったことになる）。
 * detail が読めない記録は、飛ばして先へ進む（1 件のために、記録係が開けなくなるのを防ぐ）。
 * 上限を超えて中身を捨てた記録は attacks に残っていないので、数え直した rollup_hours には入らない
 * （source_days の件数だけでは時間・罠・場所が分からないので、組み立て直そうとはしない）。
 * @param db 記録係の SQLite（集計表はもう作ってあること）
 * @param options 除ける送り元と、数え直す集計表
 * @returns 足した件数と、飛ばした件数
 */
export function backfillRollups(db: DatabaseSync, options: RollupOptions = {}): BackfillResult {
  // 数え直す表の、入れられなかった件数も一から数え直す
  const deleteSpill = db.prepare("DELETE FROM rollup_spill WHERE name = ?");
  for (const table of options.tables ?? ROLLUP_TABLES) deleteSpill.run(table);
  const writer = createRollupWriter(db, options);
  const rows = db
    .prepare(
      `SELECT id, trap, started_at, ended_at, source_ip, detail, country, city, latitude, longitude, as_org,
        repeat_count, repeat_held_ms, last_ended_at
      FROM attacks ORDER BY id`,
    )
    .iterate() as Iterable<{
    id: number;
    trap: string;
    started_at: string;
    ended_at: string;
    source_ip: string;
    detail: string;
    country: string | null;
    city: string | null;
    latitude: number | null;
    longitude: number | null;
    as_org: string | null;
    repeat_count: number;
    repeat_held_ms: number;
    last_ended_at: string | null;
  }>;
  const result: BackfillResult = { added: 0, skipped: 0, firstSkippedId: null };
  for (const row of rows) {
    const detail = parseDetail(row.detail);
    if (detail === null) {
      result.skipped++;
      result.firstSkippedId ??= row.id;
      continue;
    }
    const entry: RollupEntry = {
      trap: row.trap,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      sourceIp: row.source_ip,
      country: row.country,
      city: row.city,
      latitude: row.latitude,
      longitude: row.longitude,
      asOrg: row.as_org,
      detail,
      // 繰り返しをまとめた行は、まとめた回数ぶん数える
      repeat:
        row.repeat_count > 1
          ? {
              count: row.repeat_count,
              heldMs: row.repeat_held_ms,
              lastEndedAt: row.last_ended_at ?? row.ended_at,
            }
          : undefined,
    };
    if (writer.add(entry)) result.added += row.repeat_count;
  }
  return result;
}

/**
 * attacks の detail を読む。記録係はいつも JSON のオブジェクトを入れるが、壊れた記録があっても止まらないようにする。
 * @param text detail の中身
 * @returns 読めたオブジェクト。JSON でないか、オブジェクトでなければ null
 */
function parseDetail(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * 記録を何回ぶんとして数えるか。
 * @param entry 記録
 * @returns 繰り返しをまとめた行なら、まとめた回数。ふつうは 1
 */
function timesOf(entry: RollupEntry): number {
  return entry.repeat?.count ?? 1;
}

/**
 * detail から取り出した値を、集計表の文字にする。記録係は文字しか入れないが、念のため型を確かめる。
 * @param value detail の項目
 * @returns 文字ならそのまま、無ければ ''、それ以外は文字に直したもの
 */
function textOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}
