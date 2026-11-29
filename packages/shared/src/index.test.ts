import { describe, expect, it } from "vitest";
import { AttackRecordSchema, LIMITS } from "./index.ts";

const tarpit = {
  trap: "ssh-tarpit",
  startedAt: "2026-11-29T01:00:00Z",
  endedAt: "2026-11-29T01:00:01Z",
  sourceIp: "192.0.2.1",
  sourcePort: 40000,
};

describe("AttackRecordSchema", () => {
  it("3 種類の罠の記録を受け付ける", () => {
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
      {
        ...tarpit,
        trap: "ssh-shell",
        login: { username: "root", password: "root" },
        commands: ["uname -a"],
      },
    ];
    for (const record of records) {
      expect(AttackRecordSchema.safeParse(record).success).toBe(true);
    }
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

  it("偽シェルのコマンドは、数と合計の長さに上限がある", () => {
    const shell = { ...tarpit, trap: "ssh-shell", login: { username: "a", password: "b" } };
    const tooMany = Array.from({ length: LIMITS.commands + 1 }, () => "ls");
    const tooLong = Array.from({ length: 100 }, () => "x".repeat(700));
    expect(AttackRecordSchema.safeParse({ ...shell, commands: tooMany }).success).toBe(false);
    expect(AttackRecordSchema.safeParse({ ...shell, commands: tooLong }).success).toBe(false);
  });
});
