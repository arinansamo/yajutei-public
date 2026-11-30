import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createViewerApp } from "./app.ts";
import {
  type BucketUsage,
  formatFinePercent,
  parseBucketUsage,
  readBucketUsage,
  STALE_MS,
} from "./bucket.ts";
import { renderPage } from "./page.ts";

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

describe("控えの置き場の割合の書き方", () => {
  it("1% 以上は小数 1 桁、それより小さいものは 0 でない桁を 2 つまで、どちらも切り捨てて書く", () => {
    expect(formatFinePercent(0, 8 * GIB)).toBe("0%");
    expect(formatFinePercent(48_033, 8 * GIB)).toBe("0.00055%");
    expect(formatFinePercent(48_033, 10 * GIB)).toBe("0.00044%");
    expect(formatFinePercent(5, 1000)).toBe("0.50%");
    expect(formatFinePercent(9, 1000)).toBe("0.90%");
    expect(formatFinePercent(10, 1000)).toBe("1.0%");
    expect(formatFinePercent(999, 1000)).toBe("99.9%");
    expect(formatFinePercent(1200, 1000)).toBe("120.0%");
  });
});

describe("控えの置き場のメーター", () => {
  /** 来客のいないページを、控えの置き場の読んだ結果だけ変えて組み立てる。 */
  const render = (bucket: Parameters<typeof renderPage>[3]) =>
    String(renderPage(null, NOW, null, bucket));
  const counted = (usage: Record<string, unknown>, stale = false) => ({
    state: "counted" as const,
    stale,
    usage: parseBucketUsage(JSON.stringify(sample(usage))) as BucketUsage,
  });

  it("層ごとに、止める線に対する割合・置いた量・止める線・無料の枠に対する割合と、数えた時刻を出す", () => {
    const html = render(counted({}));
    expect(html).toContain(
      '<div class="card usage-ok"><span class="k">控えの置き場（Standard）</span><span class="num">0.00055%</span>',
    );
    expect(html).toContain('<span class="of">46 KiB / 止める線 8 GiB（8 個）</span>');
    expect(html).toContain('<span class="of">無料の枠 10 GiB の 0.00044%</span>');
    expect(html).toContain(
      '<div class="card usage-ok"><span class="k">古い記録の置き場（Archive）</span><span class="num">0%</span>',
    );
    expect(html).toContain('<span class="of">0 B / 止める線 9 GiB（0 個）</span>');
    expect(html).toContain(
      '<span class="mono">2026-11-30 03:35:12</span>（日本時間）に数えたもの。毎晩の控えと、古い記録を引っ越した回に数え直します',
    );
    expect(html).not.toContain("bucket-counted stale");
  });

  it("止める線の 7 割・9 割で色と見出しが変わり、棒は 100% で止まる", () => {
    const html = render(
      counted({
        standard: { bytes: 0.75 * 8 * GIB, objects: 14, limitBytes: 8 * GIB, freeBytes: 10 * GIB },
        archive: { bytes: 10 * GIB, objects: 3, limitBytes: 9 * GIB, freeBytes: 10 * GIB },
      }),
    );
    expect(html).toContain(
      '<div class="card usage-warn"><span class="k">控えの置き場（Standard）（7 割を超えました。残せる控えが減ります）</span><span class="num">75.0%</span>',
    );
    expect(html).toContain(
      '<div class="card usage-full"><span class="k">古い記録の置き場（Archive）（9 割を超えました。もうすぐ引っ越せなくなります）</span><span class="num">111.1%</span><span class="bar"><span style="width:100.0%"></span></span>',
    );
    expect(html).toContain('<span class="of">無料の枠 10 GiB の 100.0%</span>');
  });

  it("古いときは、毎晩の控えが止まっていないか確かめるよう目立たせる", () => {
    const html = render(counted({}, true));
    expect(html).toContain('<p class="sub bucket-counted stale">');
    expect(html).toContain("1 日半より前なので、毎晩の控えが止まっていないか確かめてください");
  });

  it("ほかの層に置いたものがあれば、断り書きを出す", () => {
    const html = render(counted({ other: { bytes: 2048, objects: 1 } }));
    expect(html).toContain("ほかの層にも 2 KiB（1 個）置いてあります");
  });

  it("まだ数えていない・読めないときは、札 1 枚でそう出す", () => {
    expect(render({ state: "missing" })).toContain(
      '<span class="k">控えの置き場</span><span class="num none">—</span><span class="of">まだ数えていません。毎晩の控え（日本時間 3 時半ごろ）が動くと出ます</span>',
    );
    expect(render({ state: "broken" })).toContain(
      "数えた結果（bucket-usage.json）を読めませんでした",
    );
    expect(render({ state: "broken" })).not.toContain("数えたもの");
  });

  it("出さないと決めたら（null）、何も出さない", () => {
    expect(render(null)).not.toContain("控えの置き場");
  });

  it("ファイルの中の文字は、エスケープして出す", () => {
    const html = render(counted({ bucket: '<script>alert("x")</script>' }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("来客名簿のページに、記録の置き場のメーターと並べて出す", async () => {
    const file = tempJsonPath();
    writeFileSync(file, JSON.stringify(sample()));
    const app = createViewerApp({
      openDb: () => null,
      now: () => NOW,
      usage: () => ({ usedBytes: 32 * 1024, maxBytes: 10 * GIB }),
      bucketUsage: () => readBucketUsage(file, NOW),
    });
    const html = await (await app.request("/")).text();
    const db = html.indexOf('<span class="k">記録の置き場</span>');
    const standard = html.indexOf('<span class="k">控えの置き場（Standard）</span>');
    const archive = html.indexOf('<span class="k">古い記録の置き場（Archive）</span>');
    expect(db).toBeGreaterThan(-1);
    expect(standard).toBeGreaterThan(db);
    expect(archive).toBeGreaterThan(standard);
  });
});
