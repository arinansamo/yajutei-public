import { describe, expect, it } from "vitest";
import { clip, countryName, formatHeld, formatHeldTotal, formatJst, renderPage } from "./page.ts";
import { jstDayRange } from "./summary.ts";
import { formatBytes, formatPercent, usageLevel } from "./usage.ts";

describe("長さと時刻の書き方", () => {
  it("奪った時間の合計は、時間・分・秒で書く", () => {
    expect(formatHeldTotal(0)).toBe("0時間0分0秒");
    expect(formatHeldTotal(999)).toBe("0時間0分0秒");
    expect(formatHeldTotal(3_723_000)).toBe("1時間2分3秒");
    expect(formatHeldTotal(1234 * 3_600_000)).toBe("1,234時間0分0秒");
  });

  it("来客 1 件の長さは、短ければミリ秒や秒で書く", () => {
    expect(formatHeld(0)).toBe("0ミリ秒");
    expect(formatHeld(999)).toBe("999ミリ秒");
    expect(formatHeld(1000)).toBe("1.0秒");
    expect(formatHeld(59_999)).toBe("59.9秒");
    expect(formatHeld(60_000)).toBe("1分0秒");
    expect(formatHeld(3_723_000)).toBe("1時間2分3秒");
  });

  it("時刻は日本時間で書き、読めない時刻はそのまま出す", () => {
    expect(formatJst("2026-11-28T15:00:00.000Z")).toBe("2026-11-29 00:00:00");
    expect(formatJst("not a time")).toBe("not a time");
  });

  it("日本時間の今日の境目", () => {
    const today = { start: "2026-11-28T15:00:00.000Z", end: "2026-11-29T15:00:00.000Z" };
    expect(jstDayRange(new Date("2026-11-28T15:00:00.000Z"))).toEqual(today);
    expect(jstDayRange(new Date("2026-11-29T14:59:59.999Z"))).toEqual(today);
    expect(jstDayRange(new Date("2026-11-28T14:59:59.999Z")).start).toBe(
      "2026-11-27T15:00:00.000Z",
    );
  });

  it("長い文字は、文字を割らずに切る", () => {
    expect(clip("abc", 3)).toBe("abc");
    expect(clip("abcd", 3)).toBe("ab…");
    expect(clip("🍵🍵🍵🍵", 3)).toBe("🍵🍵…");
  });
});

describe("国の名前", () => {
  it("国の 2 文字を日本語の名前にし、読めない書き方はそのまま出す", () => {
    expect(countryName("JP")).toBe("日本");
    expect(countryName("US")).toBe("アメリカ合衆国");
    expect(countryName("12345")).toBe("12345");
  });
});

describe("満杯メーターの書き方", () => {
  it("大きさは 1024 倍ごとの単位で、実際より大きく見えないよう切り捨てて書く", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KiB");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(32 * 1024)).toBe("32 KiB");
    expect(formatBytes(1024 ** 2 - 1)).toBe("1023 KiB");
    expect(formatBytes(1.99 * 1024 ** 3)).toBe("1.9 GiB");
    expect(formatBytes(10 * 1024 ** 3)).toBe("10 GiB");
    expect(formatBytes(3 * 1024 ** 5)).toBe("3072 TiB");
  });

  it("割合は小数 1 桁で、切り上げない", () => {
    expect(formatPercent({ usedBytes: 0, maxBytes: 1000 })).toBe("0.0%");
    expect(formatPercent({ usedBytes: 699.9, maxBytes: 1000 })).toBe("69.9%");
    expect(formatPercent({ usedBytes: 1000, maxBytes: 1000 })).toBe("100.0%");
  });

  it("7 割から目立たせ、9 割から赤くする", () => {
    const at = (usedBytes: number) => usageLevel({ usedBytes, maxBytes: 1000 });
    expect(at(0)).toBe("ok");
    expect(at(699)).toBe("ok");
    expect(at(700)).toBe("warn");
    expect(at(899)).toBe("warn");
    expect(at(900)).toBe("full");
    expect(at(1200)).toBe("full");
  });

  it("札の色と見出しが段階で変わり、棒は 100% で止まる", () => {
    const card = (usedBytes: number) =>
      String(renderPage(null, new Date(0), { usedBytes, maxBytes: 1000 }));
    expect(card(100)).toContain('<div class="card usage-ok"><span class="k">記録の置き場</span>');
    expect(card(750)).toContain(
      '<div class="card usage-warn"><span class="k">記録の置き場（7 割を超えました）</span><span class="num">75.0%</span>',
    );
    expect(card(900)).toContain('<div class="card usage-full">');
    expect(card(1200)).toContain('<span class="num">120.0%</span>');
    expect(card(1200)).toContain('<span style="width:100.0%"></span>');
    expect(card(1200)).toContain('<span class="of">1.1 KiB / 1000 B</span>');
  });
});
