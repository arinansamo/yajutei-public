import { readFileSync } from "node:fs";
import type { AttackRecord } from "@yajutei/shared";
import { describe, expect, it } from "vitest";
import { createWordpressTrap } from "./app.ts";
import { leakedFile } from "./leaked-config.ts";

/** 偽物を返すはずの置き場所と、中身に入っているはずの文字。 */
const LEAKED: [string, string][] = [
  ["/.env", "WP_ADMIN_PASSWORD=114514"],
  ["/.env.production", "APP_ENV=production"],
  ["/.env.staging", "APP_ENV=staging"],
  ["/.env.local", "APP_DEBUG=true"],
  ["/.env.test", "APP_ENV=testing"],
  ["/.env.bak", "DB_PASSWORD=114514"],
  ["/app/.env", "DB_USERNAME=yaju"],
  ["/var/www/.env", "DB_USERNAME=yaju"],
  ["/.git/config", '[remote "origin"]'],
  ["/.git/HEAD", "ref: refs/heads/main"],
  ["/.git/logs/HEAD", "commit (initial)"],
  ["/api/.git/config", "url = https://yaju:114514@git.internal/"],
  ["/.git-credentials", "https://yaju:114514@git.internal"],
  ["/.aws/credentials", "aws_secret_access_key"],
  ["/credentials.json", '"password": "114514"'],
  ["/service-account.json", '"type": "service_account"'],
  ["/.npmrc", "_authToken="],
  ["/.netrc", "password 114514"],
  ["/.htpasswd", "yaju:$apr1$"],
  ["/wp-config.php.bak", "define( 'DB_USER', 'yaju' );"],
  ["/wp-config.php~", "define( 'DB_USER', 'yaju' );"],
  ["/wp-config.php.old", "define( 'DB_USER', 'yaju' );"],
  ["/wp-config.txt", "define( 'DB_USER', 'yaju' );"],
  ["/wp-config.bak", "define( 'DB_USER', 'yaju' );"],
  ["/config.php.bak", "$db_pass = '114514';"],
  ["/config.php~", "$db_pass = '114514';"],
  ["/database.php.bak", "$db_pass = '114514';"],
];

/** 偽物を返さないはずの置き場所。本物なら実行されて中身が出ないものや、中身の無い枠など。 */
const NOT_LEAKED = [
  "/wp-config.php",
  "/config.php",
  "/database.php",
  "/.git/index",
  "/.git/",
  "/.env/",
  "/.envrc",
  "/a/b/c/d/.env",
  "/wp-config.php.swp",
  "/wp-config.php.zip",
];

/** 偽物のファイルの中身を文字で読む。無ければ空。 */
function textOf(path: string): string {
  const body = leakedFile(path)?.body ?? "";
  return typeof body === "string" ? body : Buffer.from(body).toString();
}

/** 罠を作る。送られた記録もためておく。 */
function setup(delays: readonly number[] = [1]) {
  const records: AttackRecord[] = [];
  const app = createWordpressTrap({
    report: (record) => records.push(record),
    source: () => ({ ip: "203.0.113.5", port: 51234 }),
    leakedFileDelaysMs: delays,
  });
  return { app, records };
}

describe("偽の秘密のファイル", () => {
  it("よく探される秘密のファイルに、それらしい偽物を 200 で返す", async () => {
    const { app } = setup();
    for (const [path, expected] of LEAKED) {
      const res = await app.request(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-powered-by"), path).toBe("PHP/7.4.3");
      expect(await res.text(), path).toContain(expected);
    }
  });

  it("JSON のファイルは JSON として読める", async () => {
    const { app } = setup();
    for (const path of ["/credentials.json", "/service-account.json"]) {
      const res = await app.request(path);
      expect(res.headers.get("content-type"), path).toContain("application/json");
      expect(() => JSON.parse(textOf(path)), path).not.toThrow();
    }
  });

  it("本物なら中身が出ないファイルや、知らない置き場所には偽物を返さない", async () => {
    const { app } = setup();
    for (const path of NOT_LEAKED) {
      expect(leakedFile(path), path).toBeNull();
      expect((await app.request(path)).status, path).toBe(404);
    }
  });

  it("中身に、実在のサービスの宛先を書かない", () => {
    const real = /github\.com|gitlab\.com|amazonaws\.com|googleapis\.com|google\.com|npmjs\.org/;
    for (const [path] of LEAKED) {
      const body = textOf(path);
      expect(body, path).not.toMatch(real);
      // 宛先の名前は、localhost か、どこにも通じない .internal だけ
      for (const [, host] of body.matchAll(
        /(?:https?:\/\/(?:[^@/\s]+@)?|@|\/\/|machine )([\w.-]+)/g,
      )) {
        expect(host === "localhost" || host?.endsWith(".internal"), `${path}: ${host}`).toBe(true);
      }
    }
  });

  it("鍵の形の文字はプログラムの中で組み立て、リポジトリには鍵の形のまま置かない", () => {
    const source = readFileSync(new URL("./leaked-config.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/AKIA[0-9A-Z]{16}/);
    expect(source).not.toMatch(/npm_[A-Za-z0-9]{36}/);
    expect(source).not.toContain("BEGIN PRIVATE KEY");
    // 返す中身のほうは、鍵の形に見える
    expect(textOf("/.aws/credentials")).toMatch(/AKIA[0-9A-Z]{16}/);
    expect(textOf("/.npmrc")).toMatch(/npm_[A-Za-z0-9]{36}/);
    expect(textOf("/service-account.json")).toContain("BEGIN PRIVATE KEY");
  });

  it("返す前に待たせ、渡した偽物はページと 200 で記録に残る", async () => {
    const { app, records } = setup([300]);
    const started = Date.now();
    const res = await app.request("/.git/config");
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ trap: "wordpress", path: "/.git/config", status: 200 });
  });

  it("同時に待たせる数が上限を超えたら、待たせずに返す", async () => {
    const app = createWordpressTrap({
      report: () => {},
      source: () => null,
      leakedFileDelaysMs: [500],
      maxLeakedFileWaiting: 1,
    });
    const started = Date.now();
    const first = app.request("/.env");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await app.request("/.aws/credentials")).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(400);
    expect((await first).status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(450);
  });
});
