import { describe, expect, it } from "vitest";
import { clip, countryName, formatHeld, formatHeldTotal, formatJst } from "./page.ts";
import { jstDayRange } from "./summary.ts";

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
