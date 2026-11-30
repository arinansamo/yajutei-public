import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseBucketUsage, readBucketUsage, STALE_MS } from "./bucket.ts";

/** 今の時刻。日本時間で 2026-11-30 12:00。 */
const NOW = new Date("2026-11-30T03:00:00.000Z");
const GIB = 1024 ** 3;

/** サーバーの上の仕組み（bucket_usage.py）が書くのと同じ形の中身。 */
function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    countedAt: "2026-11-29T18:35:12Z",
    bucket: "yajutei-backup",
    standard: { bytes: 48_033, objects: 8, limitBytes: 8 * GIB, freeBytes: 10 * GIB },
    archive: { bytes: 0, objects: 0, limitBytes: 9 * GIB, freeBytes: 10 * GIB },
    other: { bytes: 0, objects: 0 },
    ...overrides,
  };
}

/** 片付けるフォルダ。 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一時フォルダの中の、JSON の場所。ファイルはまだ作らない。 */
function tempJsonPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-bucket-"));
  dirs.push(dir);
  return path.join(dir, "bucket-usage.json");
}

describe("控えの置き場の JSON を読む", () => {
  it("サーバーの上の仕組みが書いた形を読む", () => {
    const file = tempJsonPath();
    writeFileSync(file, `${JSON.stringify(sample())}\n`);
    const read = readBucketUsage(file, NOW);
    expect(read).toEqual({
      state: "counted",
      stale: false,
      usage: {
        countedAt: "2026-11-29T18:35:12Z",
        bucket: "yajutei-backup",
        standard: { bytes: 48_033, objects: 8, limitBytes: 8 * GIB, freeBytes: 10 * GIB },
        archive: { bytes: 0, objects: 0, limitBytes: 9 * GIB, freeBytes: 10 * GIB },
        other: { bytes: 0, objects: 0 },
      },
    });
  });

  it("ファイルが無ければ、まだ数えていないとみなす", () => {
    expect(readBucketUsage(tempJsonPath(), NOW)).toEqual({ state: "missing" });
  });

  it("読めない・形が違うものは、壊れているとみなして投げない", () => {
    const file = tempJsonPath();
    const broken = (text: string) => {
      writeFileSync(file, text);
      return readBucketUsage(file, NOW).state;
    };
    expect(broken("")).toBe("broken");
    expect(broken('{"version":1,"countedAt":"2026-11-29T18:3')).toBe("broken");
    expect(broken("[]")).toBe("broken");
    expect(broken(JSON.stringify(sample({ version: 2 })))).toBe("broken");
    expect(broken(JSON.stringify(sample({ countedAt: "きのう" })))).toBe("broken");
    expect(broken(JSON.stringify(sample({ bucket: 1 })))).toBe("broken");
    expect(broken(JSON.stringify(sample({ archive: undefined })))).toBe("broken");
    expect(broken(JSON.stringify(sample({ other: null })))).toBe("broken");
    const tier = (patch: Record<string, unknown>) =>
      JSON.stringify(sample({ standard: { ...(sample().standard as object), ...patch } }));
    expect(broken(tier({ bytes: -1 }))).toBe("broken");
    expect(broken(tier({ bytes: 1.5 }))).toBe("broken");
    expect(broken(tier({ bytes: "48033" }))).toBe("broken");
    // 割り算の分母にするので、0 は受けない
    expect(broken(tier({ limitBytes: 0 }))).toBe("broken");
    expect(broken(tier({ freeBytes: 0 }))).toBe("broken");
  });

  it("ファイルでないものや、大きすぎるものは読まない", () => {
    const dir = tempJsonPath();
    mkdirSync(dir);
    expect(readBucketUsage(dir, NOW).state).toBe("broken");
    const big = tempJsonPath();
    writeFileSync(big, JSON.stringify(sample({ padding: "x".repeat(70_000) })));
    expect(readBucketUsage(big, NOW).state).toBe("broken");
  });

  it("数えてから 1 日半を超えたら、古いとみなす", () => {
    const file = tempJsonPath();
    const at = (countedAt: string) => {
      writeFileSync(file, JSON.stringify(sample({ countedAt })));
      const read = readBucketUsage(file, NOW);
      return read.state === "counted" ? read.stale : null;
    };
    expect(at(new Date(NOW.getTime() - STALE_MS).toISOString())).toBe(false);
    expect(at(new Date(NOW.getTime() - STALE_MS - 1000).toISOString())).toBe(true);
  });

  it("中身だけを確かめる口も、同じ形を受ける", () => {
    expect(parseBucketUsage(JSON.stringify(sample()))?.standard.objects).toBe(8);
    expect(parseBucketUsage("null")).toBeNull();
  });
});
