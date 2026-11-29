/**
 * 記録の DB が満杯に近づいたとき、古い生の記録を別の SQLite のファイルへ写して、DB から消す（引っ越し）。
 *
 * 写したファイルは、サーバーの仕組み（server/setup.sh の yajutei-archive）が圧縮して Object Storage のアーカイブへ置く。
 * 置けたことを確かめてから、ここで DB から消す。画面の数字は消さない集計表（rollup_*）から出しているので、生の記録を消しても変わらない。
 *
 * 引っ越すのは attacks の表の記録だけ。番号（id）の小さい順、つまり古い順に引っ越す。
 */
import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** 使い具合（DB の上限に対する割合）。 */
export type Usage = {
  /** 使っている大きさ（バイト）。空きページを除いた本体と、-wal の大きさの合計 */
  usedBytes: number;
  /** DB の上限（バイト） */
  maxBytes: number;
  /** usedBytes ÷ maxBytes */
  ratio: number;
};

/** 引っ越すかどうかの見立て。 */
export type ArchivePlan = Usage &
  ({ action: "none" } | { action: "archive"; cutoffId: number; rows: number; bytesToFree: number });

/** planArchive の決まり。 */
export type PlanOptions = {
  maxBytes: number;
  /** 使い具合がこの割合を超えたら引っ越す */
  startRatio: number;
  /** 引っ越したあとに、使い具合をこの割合まで下げる */
  targetRatio: number;
  /** -wal の大きさ（バイト）。無ければ 0 */
  walBytes: number;
};

/**
 * 今の使い具合を測る。SQLite は記録を消してもファイルが縮まない（消した分は空きページとして再利用される）ので、
 * ファイルの大きさではなく、空きページを除いたページの数で数える。
 * @param db 記録の DB
 * @param maxBytes DB の上限（バイト）
 * @param walBytes -wal の大きさ（バイト）
 */
export function measureUsage(db: DatabaseSync, maxBytes: number, walBytes: number): Usage {
  const { page_size: pageSize } = db.prepare("PRAGMA page_size").get() as { page_size: number };
  const { page_count: pageCount } = db.prepare("PRAGMA page_count").get() as {
    page_count: number;
  };
  const { freelist_count: freelist } = db.prepare("PRAGMA freelist_count").get() as {
    freelist_count: number;
  };
  const usedBytes = (pageCount - freelist) * pageSize + walBytes;
  return { usedBytes, maxBytes, ratio: usedBytes / maxBytes };
}

/**
 * 引っ越すかどうかと、どこまで引っ越すかを決める。
 * 記録 1 件あたりの大きさは「使っている大きさ ÷ 記録の数」で見積もる。集計表などの分も含むので大きめに出て、
 * 引っ越す件数は少なめになる。下がりきらなければ、次に見たときに続きを引っ越す。
 * @param db 記録の DB
 * @param options 上限と、引っ越しを始める割合・下げる先の割合
 * @returns 引っ越さないなら action が none。引っ越すなら、ここまでの番号（cutoffId）と件数
 */
export function planArchive(db: DatabaseSync, options: PlanOptions): ArchivePlan {
  const usage = measureUsage(db, options.maxBytes, options.walBytes);
  if (usage.ratio < options.startRatio) return { ...usage, action: "none" };
  const { n: total } = db.prepare("SELECT count(*) AS n FROM attacks").get() as { n: number };
  if (total === 0) return { ...usage, action: "none" };
  const bytesToFree = usage.usedBytes - options.targetRatio * options.maxBytes;
  const rows = Math.min(total, Math.max(1, Math.ceil(bytesToFree / (usage.usedBytes / total))));
  const { id } = db
    .prepare("SELECT id FROM attacks ORDER BY id LIMIT 1 OFFSET ?")
    .get(rows - 1) as {
    id: number;
  };
  return { ...usage, action: "archive", cutoffId: id, rows, bytesToFree };
}

/** 写した結果。 */
export type ExportResult = {
  rows: number;
  firstStartedAt: string | null;
  lastStartedAt: string | null;
};

/**
 * 番号が cutoffId 以下の記録を、別の SQLite のファイルへ写す。ファイルには、写した範囲の覚え書き（archive_info）も入れる。
 * @param db 記録の DB
 * @param cutoffId ここまでの番号を写す
 * @param file 写す先のファイル。まだ無いこと
 * @param now 写した時刻
 */
export function exportArchive(
  db: DatabaseSync,
  cutoffId: number,
  file: string,
  now: Date = new Date(),
): ExportResult {
  if (!Number.isSafeInteger(cutoffId) || cutoffId < 1)
    throw new Error(`番号が正しくありません: ${cutoffId}`);
  if (fileExists(file)) throw new Error(`写す先のファイルが、すでにあります: ${file}`);
  db.prepare("ATTACH DATABASE ? AS archive").run(file);
  try {
    // CREATE TABLE ... AS SELECT には値を当てはめられないので、番号は整数と確かめてから埋め込む
    db.exec(`CREATE TABLE archive.attacks AS SELECT * FROM main.attacks WHERE id <= ${cutoffId}`);
    const summary = db
      .prepare(
        "SELECT count(*) AS rows, min(started_at) AS first, max(started_at) AS last FROM archive.attacks",
      )
      .get() as { rows: number; first: string | null; last: string | null };
    db.exec("CREATE TABLE archive.archive_info (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const info = db.prepare("INSERT INTO archive.archive_info (key, value) VALUES (?, ?)");
    info.run("created_at", now.toISOString());
    info.run("to_id", String(cutoffId));
    info.run("rows", String(summary.rows));
    info.run("first_started_at", summary.first ?? "");
    info.run("last_started_at", summary.last ?? "");
    return { rows: summary.rows, firstStartedAt: summary.first, lastStartedAt: summary.last };
  } finally {
    db.exec("DETACH DATABASE archive");
  }
}

/**
 * 写し終えた記録を、DB から消す。写したときと件数が合わなければ、何も消さずに止める。
 * 記録係が書き込み続けられるよう、少しずつ消してはまとまりを閉じる。
 *
 * resume は、前の回にアーカイブへ置いたあと、消すのが途中で失敗したときのやり直し。
 * 置いたアーカイブには番号 cutoffId までの記録が全部入っているので、残りが写した件数より少なくても（途中まで消えていても）続きを消してよい。
 * 多いときは、写したときと中身が違うので止める。
 * @param db 記録の DB
 * @param cutoffId ここまでの番号を消す
 * @param expectedRows 写した件数
 * @param options batch は 1 回のまとまりで消す件数、resume はやり直しかどうか
 * @returns 消した件数
 */
export function deleteArchived(
  db: DatabaseSync,
  cutoffId: number,
  expectedRows: number,
  { batch = 5000, resume = false }: { batch?: number; resume?: boolean } = {},
): number {
  const { n } = db.prepare("SELECT count(*) AS n FROM attacks WHERE id <= ?").get(cutoffId) as {
    n: number;
  };
  if (resume ? n > expectedRows : n !== expectedRows) {
    throw new Error(`写した件数（${expectedRows}）と、消す件数（${n}）が合わないので消しません`);
  }
  const remove = db.prepare(
    "DELETE FROM attacks WHERE id IN (SELECT id FROM attacks WHERE id <= ? ORDER BY id LIMIT ?)",
  );
  let deleted = 0;
  for (;;) {
    db.exec("BEGIN IMMEDIATE");
    let changes: number;
    try {
      changes = Number(remove.run(cutoffId, batch).changes);
      db.exec("COMMIT");
    } catch (error) {
      // ディスクの不調などで失敗したら、まとまりを開いたままにしない
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
    deleted += changes;
    if (changes < batch) return deleted;
  }
}

/**
 * 割合の環境変数を読む。無ければ既定の値。数でないか、0 から 1 の外なら止める（黙って既定の値に落とさない）。
 * @param value 環境変数の値
 * @param fallback 無いときの値
 * @param name 環境変数の名前（止めるときの知らせに使う）
 */
export function parseRatio(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const ratio = Number(value);
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw new Error(`${name} は 0 から 1 の数にしてください: ${value}`);
  }
  return ratio;
}

/**
 * 大きさ（バイト）の環境変数を読む。無ければ既定の値。正の整数でなければ止める。
 * @param value 環境変数の値
 * @param fallback 無いときの値
 * @param name 環境変数の名前
 */
export function parseBytes(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const bytes = Number(value);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error(`${name} は正の整数（バイト）にしてください: ${value}`);
  }
  return bytes;
}

/** コマンドとして動かすときの、環境変数。 */
export type CliEnv = {
  DB_PATH?: string;
  DB_MAX_BYTES?: string;
  ARCHIVE_START_RATIO?: string;
  ARCHIVE_TARGET_RATIO?: string;
};

/**
 * コマンドとして動かす（archive-cli.ts から呼ぶ）。結果は 1 行の JSON で書き出す。
 *   plan                       引っ越すかどうかを決める
 *   export <番号> <写す先>      番号以下の記録を写す
 *   delete <番号> <件数>        写した記録を消す
 *   delete <番号> <件数> resume 前の回に消すのが途中で失敗したとき、続きを消す
 * @param args コマンドの引数
 * @param env 環境変数
 * @param openDb DB を開く
 * @param write 結果を書き出す
 */
export function runArchiveCli(
  args: readonly string[],
  env: CliEnv,
  openDb: (file: string) => DatabaseSync,
  write: (line: string) => void,
): void {
  const file = env.DB_PATH;
  if (!file) throw new Error("DB_PATH がありません");
  const db = openDb(file);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const [command, a, b, c] = args;
    if (command === "plan") {
      const startRatio = parseRatio(env.ARCHIVE_START_RATIO, 0.5, "ARCHIVE_START_RATIO");
      const targetRatio = parseRatio(env.ARCHIVE_TARGET_RATIO, 0.3, "ARCHIVE_TARGET_RATIO");
      if (targetRatio >= startRatio) {
        throw new Error("ARCHIVE_TARGET_RATIO は ARCHIVE_START_RATIO より小さくしてください");
      }
      const plan = planArchive(db, {
        maxBytes: parseBytes(env.DB_MAX_BYTES, 1024 ** 3, "DB_MAX_BYTES"),
        startRatio,
        targetRatio,
        walBytes: fileSize(`${file}-wal`),
      });
      write(JSON.stringify(plan));
    } else if (command === "export" && a && b) {
      write(JSON.stringify(exportArchive(db, Number(a), b)));
    } else if (command === "delete" && a && b && (c === undefined || c === "resume")) {
      const deleted = deleteArchived(db, wholeNumber(a, "番号", 1), wholeNumber(b, "件数", 0), {
        resume: c === "resume",
      });
      write(JSON.stringify({ deleted }));
    } else if (command === "count" && a) {
      const { n } = db
        .prepare("SELECT count(*) AS n FROM attacks WHERE id <= ?")
        .get(wholeNumber(a, "番号", 1)) as { n: number };
      write(JSON.stringify({ rows: n }));
    } else {
      throw new Error(
        "使い方: plan | export <番号> <写す先> | delete <番号> <件数> [resume] | count <番号>",
      );
    }
  } finally {
    db.close();
  }
}

/**
 * コマンドの引数の整数を読む。整数でないか、min より小さければ止める（export と同じく、数でない値で先へ進まない）。
 * @param value 引数
 * @param name 何の数か（止めるときの知らせに使う）
 * @param min いちばん小さい値
 */
function wholeNumber(value: string, name: string, min: number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`${name}が正しくありません: ${value}`);
  return n;
}

/** ファイルの大きさ。無ければ 0。 */
function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** ファイルがあるか。 */
function fileExists(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch {
    return false;
  }
}
