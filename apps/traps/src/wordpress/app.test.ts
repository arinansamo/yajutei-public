import { type AttackRecord, AttackRecordSchema, LIMITS } from "@yajutei/shared";
import { describe, expect, it } from "vitest";
import { createWordpressTrap } from "./app.ts";

/** 送られた記録をためておく偽の記録係と一緒に、罠を作る。 */
function setup() {
  const records: AttackRecord[] = [];
  const app = createWordpressTrap({
    report: (record) => records.push(record),
    source: () => ({ ip: "::ffff:203.0.113.5", port: 51234 }),
  });
  return { app, records };
}

/** フォームを送る。 */
function postForm(
  app: ReturnType<typeof setup>["app"],
  path: string,
  form: Record<string, string>,
) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
}

describe("偽 WordPress", () => {
  it("どの応答にも、作り物だと分かる見出しを付けず、WordPress らしく名乗る", async () => {
    const { app } = setup();
    for (const path of ["/", "/wp-login.php", "/no-such-page", "/wp-admin/"]) {
      const res = await app.request(path);
      expect(res.headers.get("x-powered-by")).toBe("PHP/7.4.3");
      expect(res.headers.get("server")).toMatch(/^nginx\//);
      const text = await res.text();
      expect(text.toLowerCase()).not.toContain("hono");
    }
  });

  it("見つからないページは、Hono の既定ではなく WordPress らしい 404 を返す", async () => {
    const { app } = setup();
    const res = await app.request("/no-such-page");
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).not.toBe("404 Not Found");
    expect(text).toContain("ないです");
  });

  it("名簿のバックアップのふりをするファイルは置かず、ほかの無いページと同じ 404 を返す", async () => {
    const { app } = setup();
    for (const path of [
      "/backup.sql",
      "/db.sql",
      "/database.sql",
      "/wp-content/backup-db/backup.sql",
      "/customers.csv",
      "/wp-content/uploads/customers.csv",
    ]) {
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).toContain("ないです");
    }
  });

  it("ログインは決して成功せず、試されたユーザー名とパスワードを記録する", async () => {
    const { app, records } = setup();
    for (const [log, pwd] of [
      ["admin", "123456"],
      ["admin", "admin"],
      ["", ""],
    ] as const) {
      const res = await postForm(app, "/wp-login.php", { log, pwd });
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(await res.text()).toContain('id="login_error"');
    }
    expect(records.map((record) => record.trap === "wordpress" && record.login)).toEqual([
      { username: "admin", password: "123456" },
      { username: "admin", password: "admin" },
      { username: "", password: "" },
    ]);
  });

  it("入力されたユーザー名は、タグとして読まれない形で画面に戻す", async () => {
    const { app } = setup();
    const res = await postForm(app, "/wp-login.php", {
      log: '<script>alert("x")</script>',
      pwd: "x",
    });
    const text = await res.text();
    expect(text).not.toContain("<script>");
    expect(text).toContain("&lt;script&gt;");
  });

  it("管理画面はログイン画面へ送る", async () => {
    const { app } = setup();
    const res = await app.request("/wp-admin/options.php");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/wp-login.php?redirect_to=%2Fwp-admin%2Foptions.php&reauth=1",
    );
  });

  it("XML-RPC でのログインの試行は失敗させ、試された組み合わせを記録する", async () => {
    const { app, records } = setup();
    const body = `<?xml version="1.0"?><methodCall><methodName>wp.getUsersBlogs</methodName><params><param><value><string>admin</string></value></param><param><value><string>password1</string></value></param></params></methodCall>`;
    const res = await app.request("/xmlrpc.php", {
      method: "POST",
      headers: { "content-type": "text/xml" },
      body,
    });
    expect(await res.text()).toContain("<int>403</int>");
    const record = records[0];
    expect(record?.trap === "wordpress" && record.login).toEqual({
      username: "admin",
      password: "password1",
    });
  });

  it("ユーザー一覧に、サイトの主の田所がいる", async () => {
    const { app } = setup();
    const users = (await (await app.request("/wp-json/wp/v2/users")).json()) as {
      name: string;
      description: string;
    }[];
    expect(users.find((user) => user.name === "田所")?.description).toBe("24歳、学生です");
  });

  it("リクエストごとに、記録係が受け付ける形の記録を1件送る", async () => {
    const { app, records } = setup();
    await app.request("/wp-login.php", { headers: { "user-agent": "Mozilla/5.0" } });
    await app.request("/no-such-page?x=1");
    expect(records).toHaveLength(2);
    for (const record of records) {
      expect(AttackRecordSchema.safeParse(record).success).toBe(true);
    }
    expect(records[1]).toMatchObject({
      trap: "wordpress",
      method: "GET",
      path: "/no-such-page?x=1",
      status: 404,
      userAgent: null,
      sourceIp: "::ffff:203.0.113.5",
      sourcePort: 51234,
    });
  });

  it("攻撃者が送る長い文字は、記録の上限に合わせて切り詰めてから送る", async () => {
    const { app, records } = setup();
    const long = "a".repeat(5000);
    await postForm(app, `/wp-login.php?q=${long}`, { log: long, pwd: long });
    const record = records[0];
    expect(AttackRecordSchema.safeParse(record).success).toBe(true);
    expect(record?.trap === "wordpress" && record.path.length).toBe(LIMITS.path);
    expect(record?.trap === "wordpress" && record.login?.username.length).toBe(LIMITS.short);
  });

  it("大きすぎる本文は、長さを書かずに分けて送られても、nginx らしい 413 で断る", async () => {
    const { app, records } = setup();
    const chunk = new TextEncoder().encode(`log=${"a".repeat(100 * 1024)}`);
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const res = await app.request("/wp-login.php", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "transfer-encoding": "chunked",
      },
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(await res.text()).toContain("413 Request Entity Too Large");
    expect(records).toHaveLength(1);
  });

  it("送り元が分からないリクエストは記録しない", async () => {
    const records: AttackRecord[] = [];
    const app = createWordpressTrap({
      report: (record) => records.push(record),
      source: () => null,
    });
    expect((await app.request("/")).status).toBe(200);
    expect(records).toHaveLength(0);
  });

  it("大きすぎる本文は読まずに断り、記録はする", async () => {
    const { app, records } = setup();
    const res = await postForm(app, "/wp-login.php", { log: "a".repeat(100 * 1024), pwd: "x" });
    expect(res.status).toBe(413);
    expect(records).toHaveLength(1);
  });
});
