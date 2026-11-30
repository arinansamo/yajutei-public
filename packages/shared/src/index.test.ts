import { describe, expect, it } from "vitest";
import { AttackRecordSchema, parseExcludeSources } from "./index.ts";

describe("除ける送り元の指定", () => {
  it("カンマで分け、空白と空の項目を捨て、記録と同じ書き方にそろえる", () => {
    expect(parseExcludeSources(undefined)).toEqual([]);
    expect(parseExcludeSources("")).toEqual([]);
    expect(parseExcludeSources(" 192.0.2.1, ,::ffff:192.0.2.1,2001:DB8::1 ")).toEqual([
      "192.0.2.1",
      "2001:db8::1",
    ]);
  });

  it("IP アドレスでないものがあれば止める", () => {
    expect(() => parseExcludeSources("192.0.2.1,localhost")).toThrow(/localhost/);
  });
});

const tarpit = {
  trap: "ssh-tarpit",
  startedAt: "2026-11-29T01:00:00Z",
  endedAt: "2026-11-29T01:00:01Z",
  sourceIp: "192.0.2.1",
  sourcePort: 40000,
};

describe("AttackRecordSchema", () => {
  it("どの罠の記録も受け付ける", () => {
    const records = [
      tarpit,
      {
        ...tarpit,
        trap: "wordpress",
        method: "POST",
        path: "/wp-login.php",
        userAgent: null,
        status: 200,
        fakeRecords: 0,
        login: { username: "admin", password: "123456" },
      },
      { ...tarpit, trap: "telnet", login: { username: "root", password: "xc3511" } },
      { ...tarpit, trap: "telnet", login: null },
    ];
    for (const record of records) {
      expect(AttackRecordSchema.safeParse(record).success).toBe(true);
    }
  });

  it("Telnet の記録は、組み合わせの項目が無いものと、長すぎるものを弾く", () => {
    expect(AttackRecordSchema.safeParse({ ...tarpit, trap: "telnet" }).success).toBe(false);
    const long = "a".repeat(257);
    expect(
      AttackRecordSchema.safeParse({
        ...tarpit,
        trap: "telnet",
        login: { username: long, password: "" },
      }).success,
    ).toBe(false);
  });

  it("時刻はミリ秒まで書いた UTC にそろえる", () => {
    const parsed = AttackRecordSchema.parse({
      ...tarpit,
      startedAt: "2026-11-29T01:00:00Z",
      endedAt: "2026-11-29T01:00:00.5Z",
    });
    expect(parsed.startedAt).toBe("2026-11-29T01:00:00.000Z");
    expect(parsed.endedAt).toBe("2026-11-29T01:00:00.500Z");
  });

  it.each([
    ["192.0.2.1", "192.0.2.1"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["::FFFF:C000:201", "192.0.2.1"],
    ["2001:DB8:0:0::1", "2001:db8::1"],
    ["2001:db8::1", "2001:db8::1"],
  ])("IP アドレス %s を %s にそろえる", (input, expected) => {
    expect(AttackRecordSchema.parse({ ...tarpit, sourceIp: input }).sourceIp).toBe(expected);
  });

  it("終わりが始まりより前の記録は弾く（小数秒の有無が混ざっていても）", () => {
    const result = AttackRecordSchema.safeParse({
      ...tarpit,
      startedAt: "2026-11-29T01:00:00.5Z",
      endedAt: "2026-11-29T01:00:00Z",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["endedAt"]);
  });

  it("ほかの項目に誤りがあるときは、時刻の前後を比べない", () => {
    const result = AttackRecordSchema.safeParse({ ...tarpit, startedAt: "2026-02-30T00:00:00Z" });
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["startedAt"]);
  });

  it.each([
    ["IP アドレスでない", { ...tarpit, sourceIp: "not-an-ip" }],
    ["知らない項目", { ...tarpit, note: "x" }],
    ["知らない罠", { ...tarpit, trap: "telnet" }],
    ["ポートが範囲外", { ...tarpit, sourcePort: 65536 }],
  ])("%s記録は弾く", (_label, record) => {
    expect(AttackRecordSchema.safeParse(record).success).toBe(false);
  });
});
