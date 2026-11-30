import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ATTACK_ADDED_COLUMNS,
  ATTACK_ADDED_INDEXES_SQL,
  type AttackRecord,
  backfillRollups,
  createRollupWriter,
  DAILY_TOTALS_ADDED_COLUMNS,
  DB_SCHEMA_SQL,
  DEFAULT_DB_MAX_BYTES,
  measureUsage,
  networkKey,
  ROLLUP_TABLES,
  type RollupOptions,
  sourceKey,
} from "@yajutei/shared";
import { type Geo, NO_GEO } from "./geo.ts";

/**
 * 記録をためた結果。stored は中身ごとためた、counted は 1 日の上限（同じ送り元の上限か、総数の上限）を
 * 超えたか、DB の使い具合が線（rawStopRatio）を超えていたので件数だけ数えた。
 */
export type InsertResult = "stored" | "counted";

/** 1 日（UTC）に中身ごとためる記録の総数の、既定の上限。 */
export const DEFAULT_DAILY_STORED_LIMIT = 300_000;

/** DB の使い具合がこの割合以上なら、生の記録をためずに数えるだけにする（既定）。 */
export const DEFAULT_RAW_STOP_RATIO = 0.9;

/** 使い具合を測り直すまでに受け取る記録の件数（既定）。 */
export const DEFAULT_USAGE_CHECK_EVERY = 100;

/** 記録をためる口。 */
export type Store = {
  /**
   * 記録を1件ためる。同じ送り元か、すべての送り元を合わせた数が 1 日の上限を超えていたら、中身は捨てて件数だけ数える。
   * geo は攻撃元の IP から割り出した場所。割り出せなかったら省く（すべて NULL でためる）
   */
  insert: (record: AttackRecord, geo?: Geo) => InsertResult;
  /** たまっている記録の件数の目安（表を数えずに、最後の番号で答える）。 */
  count: () => number;
  /**
   * ある送り元のある日（UTC の YYYY-MM-DD）の件数。中身ごとためた数と、数だけ数えた数。来ていなければ両方 0。
   * おとといより前の日は畳んであるので、集計表に入れない送り元のほかは 0 になる
   */
  sourceDay: (sourceIp: string, day: string) => { stored: number; counted: number };
  /** ファイルを閉じる。 */
  close: () => void;
};

/** openStore の決まり。 */
export type StoreOptions = {
  /**
   * 本体のファイルの大きさの上限（バイト）。超えると書き込みが失敗し、記録係は落ちずにエラーを返す。
   * WAL の一時ファイル（-wal）はこの上限の外なので、チェックポイントのたびに WAL_SIZE_LIMIT まで切り詰める。
   * 読み手（ダッシュボードなど）が長く読み続けるとチェックポイントが進まないので、読み取りは短く済ませること
   */
  maxBytes?: number;
  /** 同じ送り元の記録を、1 日（UTC）に中身ごとためる件数の上限。超えた分は件数だけ数える */
  perSourceDailyLimit?: number;
  /**
   * IPv6 の同じ /48 の記録を、1 日（UTC）に中身ごとためる件数の上限。超えた分は、同じ送り元の上限を超えたのと同じく件数だけ数える。
   * /64 を次々に変えて、/64 ごとの上限をそれぞれ使い切るのを押さえる
   */
  perNetworkDailyLimit?: number;
  /**
   * すべての送り元を合わせて、1 日（UTC）に中身ごとためる記録の総数の上限。超えた分は件数だけ数える。
   * 送り元を大量に変える大群が来ても、DB が数日で上限に届いて、そこから先の記録を取りこぼさないようにする
   */
  dailyStoredLimit?: number;
  /**
   * DB の使い具合（空きページを除いた本体の大きさ ÷ maxBytes。-wal は数えない）がこの割合以上なら、
   * 生の記録はためずに数えるだけにする（0 より大きく 1 より小さい数）。
   * 残りは、集計表（画面の数字）を足し続けるために取っておく。引っ越しが止まって DB が満杯に近づいても、数えることだけは続ける
   */
  rawStopRatio?: number;
  /**
   * 使い具合を測り直すまでに受け取る記録の件数。毎回測らずに済ませる。
   * 測り直すまでのあいだにためる生の記録は、多くてもこの件数なので、線を少し超えるだけで済む
   */
  usageCheckEvery?: number;
  /**
   * 集計表（rollup_ で始まる表）に入れない送り元（parseExcludeSources でそろえた IP アドレス）。自分たちの試しの分など。
   * 記録そのものは、ほかの送り元と同じくためる。あとでこの指定を変えても、それまでの集計は変わらない
   */
  excludeSources?: readonly string[];
  /** 送り元・ログイン・ページの集計表の、行の数の上限。既定は ROLLUP_ROW_LIMITS。テストで小さくする */
  rollupRowLimits?: RollupOptions["rowLimits"];
  /** 気をつけてほしいことを知らせる口。既定は console.warn */
  warn?: (message: string) => void;
  /** 今の時刻。繰り返しを 1 行にまとめるのは、今の時間（UTC の 1 時間）に始まった記録だけ。テストで差し替える */
  now?: () => Date;
};

/** WAL の一時ファイル（-wal）を、チェックポイントのあとに切り詰める大きさ。 */
const WAL_SIZE_LIMIT = 64 * 1024 * 1024;

/**
 * SQLite のファイルを開き、なければ表を作る（表の形は @yajutei/shared の DB_SCHEMA_SQL）。
 *
 * 1 つの送り元が大量に叩いて DB を埋め、ほかの攻撃が記録に残らなくなるのを防ぐため、
 * 送り元（sourceKey。IPv6 は /64）と日ごとに件数を数え、上限までだけ中身をためる。
 * 件数は source_days の表に残るので、上限を超えた分も「誰が何回来たか」は分かる。
 * IPv6 は /64 を次々に変えられるので、/48 ごとにも 1 日の上限を置く（network_days の表で数える）。
 * 送り元を大量に変える大群に備えて、すべての送り元を合わせた 1 日の総数にも上限を置く（daily_totals の表で数える）。
 * source_days は送り元の数だけ行が増えるので、おとといより前の日の行は、日ごとの 1 行（source_key が '*'）に畳む。
 * 集計表に入れない送り元の行は、来客名簿が除いて数えられるよう、畳まずに残す。network_days の古い日の行は消す。
 *
 * 中身ごとためた記録は、同じまとまりの中で、消さない集計表にも足す（除ける送り元の分は足さない）。
 * 上限を超えて件数だけ数えた記録も、時間・罠・場所ごとの件数と奪った時間（rollup_hours）には足す。
 * 押し寄せのときに、画面の件数が欠けないようにするため。
 * DB の使い具合が線（rawStopRatio。既定 9 割）を超えたら、生の記録はためずに数えるだけにする。
 * 残りは集計表に足し続けるために取っておき、DB が上限に届いて画面の数字まで止まるのを防ぐ。
 *
 * 同じ送り元が、今の時間（UTC の 1 時間）に、同じ罠へ同じ中身を繰り返したときは、生の記録を 1 行にまとめて回数を数える
 * （ボットの攻撃は同じことの繰り返しがほとんどなので、1 回ずつ 1 行ためると DB がすぐ太る）。
 * 集計表には、まとめた分も 1 回ずつ足すので、画面の数字は変わらない。
 * 上限（送り元ごと・1 日の総数・使い具合の線）は、行の数ではなく回数で数える。上限を超えた回は、まとめずに数えるだけにする。
 * 前からある DB に集計表が無ければ、開くときに作り、今ある記録から一度だけ数え直して入れる。
 * @param file SQLite のファイルの場所。":memory:" ならメモリの上だけに置く
 * @param options 大きさの上限・送り元ごとの 1 日の上限・集計表に入れない送り元など
 * @returns 記録をためる口
 */
export function openStore(
  file: string,
  {
    maxBytes = DEFAULT_DB_MAX_BYTES,
    perSourceDailyLimit = 10_000,
    perNetworkDailyLimit = 50_000,
    dailyStoredLimit = DEFAULT_DAILY_STORED_LIMIT,
    excludeSources = [],
    rollupRowLimits,
    rawStopRatio = DEFAULT_RAW_STOP_RATIO,
    usageCheckEvery = DEFAULT_USAGE_CHECK_EVERY,
    warn = console.warn,
    now = () => new Date(),
  }: StoreOptions = {},
): Store {
  // 書き間違いで見張りが効かなくなったり、何もためなくなったりしないよう、おかしな値なら開かずに止める
  if (!(rawStopRatio > 0 && rawStopRatio < 1)) {
    throw new Error(`rawStopRatio は 0 より大きく 1 より小さい数にしてください: ${rawStopRatio}`);
  }
  if (!(Number.isSafeInteger(usageCheckEvery) && usageCheckEvery >= 1)) {
    throw new Error(`usageCheckEvery は 1 以上の整数にしてください: ${usageCheckEvery}`);
  }
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const { page_size: pageSize } = db.prepare("PRAGMA page_size").get() as { page_size: number };
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA wal_autocheckpoint = 1000;
    PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT};
    PRAGMA max_page_count = ${Math.max(1, Math.floor(maxBytes / pageSize))};
  `);
  // 表を作る・列を足す・集計表を数え直すまでを、ひとまとまりにする。
  // 数え直しの途中で止まっても集計表ごと無かったことになるので、次に開いたときに一から数え直せる（二重には数えない）
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = new Set(
      (
        db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as {
          name: string;
        }[]
      ).map((row) => row.name),
    );
    db.exec(DB_SCHEMA_SQL);
    // 前からある DB には、あとから足した列が無いので足す（前の記録の分は、場所は NULL、件数は 0 のまま）
    addMissingColumns(db, "attacks", ATTACK_ADDED_COLUMNS);
    addMissingColumns(db, "daily_totals", DAILY_TOTALS_ADDED_COLUMNS);
    db.exec(ATTACK_ADDED_INDEXES_SQL);
    // 日ごとの総数の表を今作ったなら、送り元と日ごとの件数を足し合わせて入れる。
    // それまで上限を超えて数えたのは、同じ送り元の上限の分だけだった
    if (!existing.has("daily_totals")) {
      db.exec(`
        INSERT INTO daily_totals (day, stored, over_source, over_total)
          SELECT day, sum(stored), sum(counted), 0 FROM source_days GROUP BY day
      `);
    }
    // 今作った集計表にだけ、今ある記録を数え直して入れる。
    // 前からあった集計表は数え直さない（古い生の記録を消したあとだと、数え直すと数字が減ってしまう）
    const missing = ROLLUP_TABLES.filter((table) => !existing.has(table));
    if (missing.length > 0) {
      const { skipped, firstSkippedId } = backfillRollups(db, {
        excludeSources,
        tables: missing,
        rowLimits: rollupRowLimits,
      });
      if (skipped > 0) {
        warn(
          `集計表の数え直しで、中身（detail）が読めない記録を ${skipped} 件飛ばしました（いちばん古いものは id ${firstSkippedId}）`,
        );
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  const rollups = createRollupWriter(db, { excludeSources, rowLimits: rollupRowLimits });

  const insertAttack = db.prepare(`
    INSERT INTO attacks (trap, started_at, ended_at, source_ip, source_port, detail,
      country, city, latitude, longitude, asn, as_org, repeat_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // 同じ目印の行があれば、回数・2 回目からの捕まえていた長さ・最後に離れた時刻を足す。無ければ何もしない（changes が 0）
  const addRepeat = db.prepare(`
    UPDATE attacks SET
      repeat_count = repeat_count + 1,
      repeat_held_ms = repeat_held_ms
        + CAST(round((julianday(:ended_at) - julianday(:started_at)) * 86400000) AS INTEGER),
      last_ended_at = max(coalesce(last_ended_at, ended_at), :ended_at)
    WHERE repeat_key = :repeat_key
  `);
  const getDay = db.prepare(
    "SELECT stored, counted FROM source_days WHERE source_key = ? AND day = ?",
  );
  const addToDay = db.prepare(`
    INSERT INTO source_days (source_key, day, stored, counted, last_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (source_key, day) DO UPDATE SET
      stored = stored + excluded.stored,
      counted = counted + excluded.counted,
      last_at = max(last_at, excluded.last_at)
  `);
  const getNetwork = db.prepare(
    "SELECT stored FROM network_days WHERE network_key = ? AND day = ?",
  );
  const addToNetwork = db.prepare(`
    INSERT INTO network_days (network_key, day, stored) VALUES (?, ?, 1)
    ON CONFLICT (network_key, day) DO UPDATE SET stored = stored + 1
  `);
  // 集計表に入れない送り元の行は畳まない（来客名簿が、その送り元の分を除いて数えるため）
  const keepKeys = JSON.stringify([...new Set(excludeSources.map(sourceKey))]);
  // 古い日の送り元ごとの行を、日ごとに '*' の 1 行へ足し合わせる。WHERE があるので ON CONFLICT と取り違えない
  const foldSourceDays = db.prepare(`
    INSERT INTO source_days (source_key, day, stored, counted, last_at)
      SELECT '*', day, sum(stored), sum(counted), max(last_at) FROM source_days
      WHERE day < :cutoff AND source_key <> '*'
        AND source_key NOT IN (SELECT value FROM json_each(:keep))
      GROUP BY day
    ON CONFLICT (source_key, day) DO UPDATE SET
      stored = stored + excluded.stored,
      counted = counted + excluded.counted,
      last_at = max(last_at, excluded.last_at)
  `);
  const dropFoldedDays = db.prepare(`
    DELETE FROM source_days
    WHERE day < :cutoff AND source_key <> '*'
      AND source_key NOT IN (SELECT value FROM json_each(:keep))
  `);
  const dropNetworkDays = db.prepare("DELETE FROM network_days WHERE day < ?");
  /** 最後に畳んだときの境の日（この日より前を畳んだ）。境が先へ進んだときだけ畳み直す */
  let foldedBefore = "";
  /**
   * 届いた記録の日の、前の日より前の source_days の行を畳み、network_days の行を消す。境が進んだときだけ動く。
   * 前の日の行を残すのは、日をまたいで終わった記録（始まりの日で数える）が、あとから届くため。
   * 境は今の時刻ではなく届いた記録の日で決める（記録の時刻は罠の時計で、攻撃者には変えられない）
   * @param day 届いた記録の日（UTC の YYYY-MM-DD）
   */
  function foldOldDays(day: string): void {
    const start = Date.parse(`${day}T00:00:00Z`);
    if (Number.isNaN(start)) return;
    const yesterday = new Date(start - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (yesterday <= foldedBefore) return;
    foldSourceDays.run({ cutoff: yesterday, keep: keepKeys });
    dropFoldedDays.run({ cutoff: yesterday, keep: keepKeys });
    dropNetworkDays.run(yesterday);
    foldedBefore = yesterday;
  }
  const getTotal = db.prepare("SELECT stored FROM daily_totals WHERE day = ?");
  const addToTotal = db.prepare(`
    INSERT INTO daily_totals (day, stored, over_source, over_total, over_usage)
      VALUES (:day, :stored, :over_source, :over_total, :over_usage)
    ON CONFLICT (day) DO UPDATE SET
      stored = stored + excluded.stored,
      over_source = over_source + excluded.over_source,
      over_total = over_total + excluded.over_total,
      over_usage = over_usage + excluded.over_usage
  `);

  /** 使い具合が線を超えていて、生の記録をためずに数えるだけにしているか。 */
  let rawStopped = false;
  /** 最後に使い具合を測ってから受け取った記録の件数。最初の記録で測るよう、はじめは間隔いっぱいにしておく */
  let sinceCheck = usageCheckEvery;
  /**
   * usageCheckEvery 件ごとに使い具合を測り直し、線を超えたか下がったかを覚える。
   * 引っ越しで古い記録が消えて下がれば、次に測ったときに、またためるようになる。
   */
  function checkUsage(): void {
    if (sinceCheck++ < usageCheckEvery) return;
    sinceCheck = 1;
    // -wal の大きさは足さない。書き込みが失敗する上限（max_page_count）は本体のページの数だけを押さえ、
    // -wal は上限の外にあるうえ、チェックポイントのあとも一番大きかったときの大きさ（64 MiB まで）のまま使い回されるので、
    // 足すと、満杯に近いかどうかと関係なく線を超えてしまうことがある
    const { ratio } = measureUsage(db, maxBytes, 0);
    const stopped = ratio >= rawStopRatio;
    if (stopped !== rawStopped) {
      const percent = `${(ratio * 100).toFixed(1)}%`;
      warn(
        stopped
          ? `記録の DB の使い具合が ${percent} になったので、生の記録はためずに数えるだけにします`
          : `記録の DB の使い具合が ${percent} に下がったので、生の記録をまたためます`,
      );
    }
    rawStopped = stopped;
  }
  // 記録は消さないので、最後の番号がそのまま件数になる。count(*) と違って表を端から数えない
  const count = db.prepare("SELECT coalesce(max(id), 0) AS n FROM attacks");

  return {
    insert(record, geo = NO_GEO) {
      const { trap, startedAt, endedAt, sourceIp, sourcePort, ...detail } = record;
      const key = sourceKey(sourceIp);
      // 日は記録の始まりの時刻（UTC の ISO 8601）の日付
      const day = startedAt.slice(0, 10);
      // 失敗して取り消したときに、畳んだ境も元に戻す（畳みが取り消されたのに境だけ進むと、その日は畳み直さなくなる）
      const foldedBeforeAtStart = foldedBefore;
      // 件数を確かめてから、記録と集計表に書くまでを、ひとまとまりにする（途中で失敗したら、どれも書かない）
      db.exec("BEGIN IMMEDIATE");
      try {
        checkUsage();
        foldOldDays(day);
        const row = getDay.get(key, day) as { stored: number } | undefined;
        const network = networkKey(sourceIp);
        const networkRow =
          network === null
            ? undefined
            : (getNetwork.get(network, day) as { stored: number } | undefined);
        const total = getTotal.get(day) as { stored: number } | undefined;
        // 同じ送り元の上限（/64 と /48）・1 日の総数の上限・使い具合の線の順に見る（どれかに届いていたら、最初に届いたもので数える）。
        // over_usage が、ほかの上限が無くてもためられなかった（DB が満杯に近かったせいで落とした）件数になるようにする
        const over: "source" | "total" | "usage" | null =
          (row?.stored ?? 0) >= perSourceDailyLimit ||
          (networkRow?.stored ?? 0) >= perNetworkDailyLimit
            ? "source"
            : (total?.stored ?? 0) >= dailyStoredLimit
              ? "total"
              : rawStopped
                ? "usage"
                : null;
        const result: InsertResult = over === null ? "stored" : "counted";
        addToTotal.run({
          day,
          stored: over === null ? 1 : 0,
          over_source: over === "source" ? 1 : 0,
          over_total: over === "total" ? 1 : 0,
          over_usage: over === "usage" ? 1 : 0,
        });
        const entry = {
          trap,
          startedAt,
          endedAt,
          sourceIp,
          country: geo.country,
          city: geo.city,
          latitude: geo.latitude,
          longitude: geo.longitude,
          asOrg: geo.asOrg,
          detail,
        };
        if (result === "stored") {
          const detailJson = JSON.stringify(detail);
          // 今の時間に始まった記録だけをまとめる。終わった時間の行は二度と書き換えないので、引っ越しは安心して写して消せる
          const hour = startedAt.slice(0, 13);
          const repeatKey =
            hour === now().toISOString().slice(0, 13)
              ? repeatKeyOf(sourceIp, trap, hour, detail, geo)
              : null;
          const repeated =
            repeatKey !== null &&
            Number(
              addRepeat.run({ repeat_key: repeatKey, started_at: startedAt, ended_at: endedAt })
                .changes,
            ) > 0;
          if (!repeated) {
            insertAttack.run(
              trap,
              startedAt,
              endedAt,
              sourceIp,
              sourcePort,
              detailJson,
              geo.country,
              geo.city,
              geo.latitude,
              geo.longitude,
              geo.asn,
              geo.asOrg,
              repeatKey,
            );
          }
          // まとめた分も、1 回ずつ中身ごとためた数に数える（1 日の上限は、行の数ではなく回数で数える）
          addToDay.run(key, day, 1, 0, endedAt);
          if (network !== null) addToNetwork.run(network, day);
          rollups.add(entry);
        } else {
          addToDay.run(key, day, 0, 1, endedAt);
          // 中身は捨てるが、時間・罠・場所ごとの件数と奪った時間には数える
          rollups.addCountOnly(entry);
        }
        db.exec("COMMIT");
        return result;
      } catch (error) {
        // ディスクがいっぱいのときなどは、SQLite が自分でまとまりを取り消している。
        // そのときに取り消しを重ねると別のエラーになり、元のエラーが隠れてしまうので、残っているときだけ取り消す
        // 取り消しが失敗しても境は戻るよう、取り消す前に戻す
        foldedBefore = foldedBeforeAtStart;
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    sourceDay(sourceIp, day) {
      const row = getDay.get(sourceKey(sourceIp), day) as
        | { stored: number; counted: number }
        | undefined;
      return { stored: row?.stored ?? 0, counted: row?.counted ?? 0 };
    },
    count() {
      const row = count.get() as { n: number };
      return row.n;
    },
    close() {
      db.close();
    },
  };
}

/**
 * 繰り返しを 1 行にまとめる目印を作る。送り元・罠・時間（UTC の 1 時間）・中身（detail）が全部同じなら、同じ目印になる。
 * 偽 WordPress なら、中身はメソッド・ページ・道具の名前・状態コード・持ち帰らせた件数・試した名前と合言葉。
 * 割り出した場所（住所録の読み直しで変わることがある）も入れて、まとめても何も失わないようにする。
 * 送り元のポートは、つなぐたびに変わるので入れない（行には最初の 1 回のポートが残る）。
 * 中身のキーの並びで目印が変わらないよう、並べ直してから SHA-256 にかけ、先頭 32 文字（128 ビット）を使う。
 * @param sourceIp 送り元の IP アドレス
 * @param trap 罠
 * @param hour 時間（'YYYY-MM-DDTHH'）
 * @param detail 罠ごとの項目
 * @param geo 割り出した場所
 */
export function repeatKeyOf(
  sourceIp: string,
  trap: string,
  hour: string,
  detail: Readonly<Record<string, unknown>>,
  geo: Geo = NO_GEO,
): string {
  const text = JSON.stringify([sourceIp, trap, hour, sortKeys(detail), sortKeys(geo)]);
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

/**
 * オブジェクトのキーを、中まで辞書順に並べ直す（JSON にしたときに、同じ中身が同じ文字になるように）。
 * @param value 並べ直す値
 */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, sortKeys(v)]),
  );
}

/**
 * 前からある DB の表に、あとから足した列が無ければ足す。
 * @param db 記録の DB
 * @param table 表の名前
 * @param added 足した列の名前と型
 */
function addMissingColumns(
  db: DatabaseSync,
  table: string,
  added: readonly (readonly [string, string])[],
): void {
  const columns = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, type] of added) {
    if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}
