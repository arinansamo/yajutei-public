import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AttackRecordSchema } from "@yajutei/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  deleteArchived,
  exportArchive,
  measureUsage,
  parseBytes,
  parseRatio,
  planArchive,
  runArchiveCli,
} from "./archive.ts";
import { openStore, type Store } from "./store.ts";

const dirs: string[] = [];
const stores: Store[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of dbs.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一時フォルダ。 */
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-archive-"));
  dirs.push(dir);
  return dir;
}

/** 記録係と同じ形の DB に、時刻をずらした記録を count 件ためる。 */
function setup(count: number) {
  const dir = tempDir();
  const file = path.join(dir, "attacks.sqlite");
  const store = openStore(file);
  stores.push(store);
  for (let i = 0; i < count; i++) {
    const startedAt = new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString();
    const record = AttackRecordSchema.parse({
      trap: "ssh-tarpit",
      startedAt,
      endedAt: new Date(Date.parse(startedAt) + 1000).toISOString(),
      sourceIp: `192.0.2.${(i % 200) + 1}`,
      sourcePort: 40000,
    });
    store.insert(record);
  }
  const db = new DatabaseSync(file);
  dbs.push(db);
  return { dir, file, db };
}

/** 集計表の件数の合計（引っ越しのあとも変わらないこと）。 */
function rollupTotal(db: DatabaseSync): number {
  return (
    db.prepare("SELECT coalesce(sum(count), 0) AS n FROM rollup_hours").get() as { n: number }
  ).n;
}

describe("古い記録の引っ越し", () => {
  it("使い具合が線より下なら、引っ越さない", () => {
    const { db } = setup(10);
    const plan = planArchive(db, {
      maxBytes: 1024 ** 3,
      startRatio: 0.5,
      targetRatio: 0.3,
      walBytes: 0,
    });
    expect(plan.action).toBe("none");
    expect(plan.ratio).toBeLessThan(0.5);
  });

  it("今の時間（UTC の 1 時間）に始まった記録は、繰り返しの回数がまだ増えるので引っ越さない", () => {
    // 記録は 2026-11-01 00:00 から 1 分ずつ 90 件（01:29 まで）
    const { db } = setup(90);
    const options = { maxBytes: 1, startRatio: 0.5, targetRatio: 0, walBytes: 0 };
    // 01 時のうちは、00 時の 60 件までしか引っ越さない
    const plan = planArchive(db, { ...options, now: new Date("2026-11-01T01:45:00.000Z") });
    expect(plan).toMatchObject({ action: "archive", rows: 60, cutoffId: 60 });
    // 00 時のうちは、引っ越せる記録が無い
    expect(planArchive(db, { ...options, now: new Date("2026-11-01T00:30:00.000Z") }).action).toBe(
      "none",
    );
    // 時間が過ぎれば、全部引っ越せる
    expect(
      planArchive(db, { ...options, now: new Date("2026-11-01T02:00:00.000Z") }),
    ).toMatchObject({ action: "archive", rows: 90 });
  });

  it("記録が 1 件も無ければ、線を超えていても引っ越さない", () => {
    const { db } = setup(0);
    const plan = planArchive(db, { maxBytes: 1, startRatio: 0.5, targetRatio: 0.3, walBytes: 0 });
    expect(plan.action).toBe("none");
  });

  it("線を超えたら、古い順に、下げる先の割合までの分を引っ越す", () => {
    const { db } = setup(100);
    const { usedBytes } = measureUsage(db, 1, 0);
    // 使い具合が 6 割になる上限にすると、3 割まで下げるには、おおよそ半分を引っ越す
    const plan = planArchive(db, {
      maxBytes: usedBytes / 0.6,
      startRatio: 0.5,
      targetRatio: 0.3,
      walBytes: 0,
    });
    expect(plan.action).toBe("archive");
    if (plan.action !== "archive") return;
    expect(plan.rows).toBe(50);
    expect(plan.cutoffId).toBe(50);
  });

  it("下げる先がとても低くても、ある記録より多くは引っ越さない", () => {
    const { db } = setup(5);
    const plan = planArchive(db, { maxBytes: 1, startRatio: 0.5, targetRatio: 0, walBytes: 100 });
    expect(plan).toMatchObject({ action: "archive", rows: 5, cutoffId: 5 });
  });

  it("写した記録だけを消し、画面の数字を出す集計表は変えない", () => {
    const { dir, db } = setup(30);
    const before = rollupTotal(db);
    const file = path.join(dir, "archive.sqlite");
    const exported = exportArchive(db, 10, file, new Date("2026-12-01T00:00:00Z"));
    expect(exported).toEqual({
      rows: 10,
      firstStartedAt: "2026-11-01T00:00:00.000Z",
      lastStartedAt: "2026-11-01T00:09:00.000Z",
    });

    const archived = new DatabaseSync(file, { readOnly: true });
    dbs.push(archived);
    expect((archived.prepare("SELECT count(*) AS n FROM attacks").get() as { n: number }).n).toBe(
      10,
    );
    expect(
      Object.fromEntries(
        (
          archived.prepare("SELECT key, value FROM archive_info").all() as {
            key: string;
            value: string;
          }[]
        ).map((r) => [r.key, r.value]),
      ),
    ).toEqual({
      created_at: "2026-12-01T00:00:00.000Z",
      to_id: "10",
      rows: "10",
      first_started_at: "2026-11-01T00:00:00.000Z",
      last_started_at: "2026-11-01T00:09:00.000Z",
    });

    expect(deleteArchived(db, 10, 10, { batch: 3 })).toBe(10);
    const left = db.prepare("SELECT min(id) AS first, count(*) AS n FROM attacks").get();
    expect(left).toEqual({ first: 11, n: 20 });
    expect(rollupTotal(db)).toBe(before);
  });

  it("消すと、使い具合（空きページを除いた大きさ）が下がる", () => {
    const { dir, db } = setup(400);
    const before = measureUsage(db, 1024 ** 3, 0).usedBytes;
    exportArchive(db, 400, path.join(dir, "archive.sqlite"));
    deleteArchived(db, 400, 400);
    expect(measureUsage(db, 1024 ** 3, 0).usedBytes).toBeLessThan(before);
  });

  it("写したときと件数が合わなければ、何も消さない", () => {
    const { db } = setup(5);
    expect(() => deleteArchived(db, 5, 4)).toThrow("合わない");
    expect((db.prepare("SELECT count(*) AS n FROM attacks").get() as { n: number }).n).toBe(5);
  });

  it("やり直し（resume）では、途中まで消えていても続きを消し、写したより多ければ止める", () => {
    const { db } = setup(10);
    // 前の回に、6 件まで消したところで失敗したことにする
    db.exec("DELETE FROM attacks WHERE id <= 6");
    expect(() => deleteArchived(db, 10, 10)).toThrow("合わない");
    // 残っている 4 件が、写したことになっている 3 件より多いので止める
    expect(() => deleteArchived(db, 10, 3, { resume: true })).toThrow("合わない");
    expect(deleteArchived(db, 10, 10, { resume: true })).toBe(4);
    expect(deleteArchived(db, 10, 10, { resume: true })).toBe(0);
  });

  it("消すのに失敗したら、まとまりを開いたままにせず、何も消さない", () => {
    const { db } = setup(5);
    db.exec(
      "CREATE TRIGGER refuse BEFORE DELETE ON attacks BEGIN SELECT RAISE(ABORT, '消せない'); END",
    );
    expect(() => deleteArchived(db, 5, 5)).toThrow("消せない");
    expect(db.isTransaction).toBe(false);
    expect((db.prepare("SELECT count(*) AS n FROM attacks").get() as { n: number }).n).toBe(5);
  });

  it("写す先がすでにあるか、番号が正しくなければ写さない", () => {
    const { dir, db } = setup(3);
    const file = path.join(dir, "exists.sqlite");
    writeFileSync(file, "");
    expect(() => exportArchive(db, 2, file)).toThrow("すでにあります");
    expect(() => exportArchive(db, 1.5, path.join(dir, "x.sqlite"))).toThrow("正しくありません");
    expect(() => exportArchive(db, 0, path.join(dir, "y.sqlite"))).toThrow("正しくありません");
  });
});

describe("引っ越しのコマンド", () => {
  it("plan・export・delete を、結果の JSON を 1 行ずつ書き出して動かす", () => {
    const { dir, file } = setup(20);
    const out: string[] = [];
    const open = (f: string) => new DatabaseSync(f);
    const env = {
      DB_PATH: file,
      DB_MAX_BYTES: "1",
      ARCHIVE_START_RATIO: "0.5",
      ARCHIVE_TARGET_RATIO: "0",
    };
    runArchiveCli(["plan"], env, open, (line) => out.push(line));
    const plan = JSON.parse(out[0] as string);
    expect(plan).toMatchObject({ action: "archive", rows: 20 });

    const target = path.join(dir, "cli.sqlite");
    runArchiveCli(["export", String(plan.cutoffId), target], env, open, (line) => out.push(line));
    expect(JSON.parse(out[1] as string)).toMatchObject({ rows: 20 });
    runArchiveCli(["delete", String(plan.cutoffId), "20"], env, open, (line) => out.push(line));
    expect(JSON.parse(out[2] as string)).toEqual({ deleted: 20 });

    // 既定の割合と上限で見ると、引っ越しは要らない
    runArchiveCli(["plan"], { DB_PATH: file }, open, (line) => out.push(line));
    expect(JSON.parse(out[3] as string)).toMatchObject({ action: "none" });
  });

  it("下げる先を 0 にすると、線を超えたときに全部を引っ越す", () => {
    const { file } = setup(8);
    const out: string[] = [];
    const db = new DatabaseSync(file);
    dbs.push(db);
    // 使い具合がちょうど 6 割になる上限にする（件数の上限に当たらないよう、上限は大きめ）
    const maxBytes = Math.ceil(measureUsage(db, 1, 0).usedBytes / 0.6);
    runArchiveCli(
      ["plan"],
      { DB_PATH: file, DB_MAX_BYTES: String(maxBytes), ARCHIVE_TARGET_RATIO: "0" },
      (f) => new DatabaseSync(f),
      (line) => out.push(line),
    );
    expect(JSON.parse(out[0] as string)).toMatchObject({ action: "archive", rows: 8 });
  });

  it("割合や大きさが数でないか範囲の外なら、既定の値に落とさずに止める", () => {
    expect(parseRatio(undefined, 0.5, "X")).toBe(0.5);
    expect(parseRatio(" ", 0.5, "X")).toBe(0.5);
    expect(parseRatio("0", 0.5, "X")).toBe(0);
    expect(() => parseRatio("abc", 0.5, "X")).toThrow("0 から 1");
    expect(() => parseRatio("1.5", 0.5, "X")).toThrow("0 から 1");
    expect(() => parseRatio("-0.1", 0.5, "X")).toThrow("0 から 1");
    expect(parseBytes(undefined, 7, "Y")).toBe(7);
    expect(parseBytes("1024", 7, "Y")).toBe(1024);
    expect(() => parseBytes("abc", 7, "Y")).toThrow("正の整数");
    expect(() => parseBytes("0", 7, "Y")).toThrow("正の整数");
    expect(() => parseBytes("1.5", 7, "Y")).toThrow("正の整数");

    const { file } = setup(1);
    const open = (f: string) => new DatabaseSync(f);
    expect(() =>
      runArchiveCli(
        ["plan"],
        { DB_PATH: file, ARCHIVE_START_RATIO: "0.3", ARCHIVE_TARGET_RATIO: "0.3" },
        open,
        () => {},
      ),
    ).toThrow("より小さく");
    expect(() =>
      runArchiveCli(["plan"], { DB_PATH: file, DB_MAX_BYTES: "abc" }, open, () => {}),
    ).toThrow("正の整数");
  });

  it("count で番号以下の件数を数え、delete と count は整数でない番号や件数で止める", () => {
    const { file } = setup(6);
    const out: string[] = [];
    const open = (f: string) => new DatabaseSync(f);
    runArchiveCli(["count", "4"], { DB_PATH: file }, open, (line) => out.push(line));
    expect(JSON.parse(out[0] as string)).toEqual({ rows: 4 });
    expect(() => runArchiveCli(["count", "abc"], { DB_PATH: file }, open, () => {})).toThrow(
      "番号が正しくありません",
    );
    expect(() => runArchiveCli(["delete", "0", "1"], { DB_PATH: file }, open, () => {})).toThrow(
      "番号が正しくありません",
    );
    expect(() =>
      runArchiveCli(["delete", "4", "x", "resume"], { DB_PATH: file }, open, () => {}),
    ).toThrow("件数が正しくありません");
  });

  it("使い方の違うときと、DB_PATH が無いときは止める", () => {
    const { file } = setup(1);
    const open = (f: string) => new DatabaseSync(f);
    expect(() => runArchiveCli(["what"], { DB_PATH: file }, open, () => {})).toThrow("使い方");
    expect(() => runArchiveCli(["plan"], {}, open, () => {})).toThrow("DB_PATH");
  });
});
