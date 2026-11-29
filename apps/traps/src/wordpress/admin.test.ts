import { describe, expect, it } from "vitest";
import { AUTH_COOKIE, hasAuthCookie, isMagicLogin, parsePaged } from "./admin.ts";
import { createWordpressTrap } from "./app.ts";

const app = createWordpressTrap({ report: () => {}, source: () => null, adminDelaysMs: [1] });

/** ログインのフォームを送る。 */
function login(log: string, pwd: string) {
  return app.request("/wp-login.php", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ log, pwd }).toString(),
  });
}

/** ログインしたふりの Cookie を持って開く。 */
function asAdmin(path: string, init: RequestInit = {}) {
  return app.request(path, {
    ...init,
    headers: { ...init.headers, cookie: `${AUTH_COOKIE}=yaju%7C1` },
  });
}

describe("合言葉のログインと、偽の管理画面", () => {
  it("合言葉のときだけ、Cookie を渡して管理画面へ送る", async () => {
    const res = await login("yaju", "114514");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/wp-admin/");
    expect(res.headers.get("set-cookie")).toContain(`${AUTH_COOKIE}=`);
  });

  it("合言葉以外は、今までどおり必ず失敗する", async () => {
    for (const [log, pwd] of [
      ["admin", "114514"],
      ["yaju", "admin"],
      ["admin", "admin"],
      ["田所", ""],
    ] as const) {
      const res = await login(log, pwd);
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.text()).toContain('id="login_error"');
    }
    expect(isMagicLogin("田所", "1919810")).toBe(true);
    expect(isMagicLogin("田所 ", "1919810")).toBe(false);
  });

  it("Cookie が無ければ、管理画面はログイン画面へ送る", async () => {
    const res = await app.request("/wp-admin/users.php");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/wp-login.php");
  });

  it("ダッシュボードにミームの数字を出す", async () => {
    const html = await (await asAdmin("/wp-admin/")).text();
    expect(html).toContain("登録会員数: 114,514人");
    expect(html).toContain("本日の売上: ¥1,919,810");
  });

  it("一覧は、何ページ先でも出て、いつも次のページがある", async () => {
    for (const paged of [1, 2, 810, 1919, 99_999_999]) {
      const html = await (await asAdmin(`/wp-admin/edit.php?paged=${paged}`)).text();
      expect(html).toContain(`${paged} / ${paged + 1} ページ`);
      expect(html).toContain(`/wp-admin/edit.php?paged=${paged + 1}`);
    }
  });

  it("会員の一覧は偽の個人情報だけで、メールは予約済みのドメインだけ", async () => {
    const html = await (await asAdmin("/wp-admin/users.php?paged=3")).text();
    const emails = [...html.matchAll(/<td>([^<]+@[^<]+)<\/td>/g)].map(
      (match) => match[1] as string,
    );
    expect(emails).toHaveLength(20);
    for (const email of emails) expect(email).toMatch(/@example\d?\.(com|net|org|jp)$/);
  });

  it("保存やファイルのアップロードは、何もせずにうまくいったふりをする", async () => {
    const res = await asAdmin("/wp-admin/update.php?action=upload-plugin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "pluginzip=x",
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("を、確かに承りました。");
  });

  it("設定の保存は、何もせずに丁寧にうまくいったふりをする", async () => {
    const res = await asAdmin("/wp-admin/options.php", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "blogname=x",
    });
    expect(await res.text()).toContain("設定を保存いたしました。");
  });

  it("コメントの投稿には、何も保存せずに丁寧にお礼を返す", async () => {
    const res = await app.request("/wp-comments-post.php", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "comment=buy+cheap+pills&author=spam&email=spam%40example.com",
    });
    // 本物と同じく 302 で投稿へ送り、送った先で丁寧にお礼を出す
    expect(res.status).toBe(302);
    const location = res.headers.get("location") as string;
    expect(location).toContain("unapproved=");
    const html = await (await app.request(location)).text();
    expect(html).toContain("誠にありがとうございます");
    expect(html).not.toContain("buy cheap pills");
  });

  it("末尾のスラッシュが無い /wp-admin は、ダッシュボードへ送る", async () => {
    const res = await asAdmin("/wp-admin");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/wp-admin/");
  });

  it("Cookie の名前は完全一致でだけ通す", () => {
    expect(hasAuthCookie(`${AUTH_COOKIE}=x`)).toBe(true);
    expect(hasAuthCookie(`a=1; ${AUTH_COOKIE}=x; b=2`)).toBe(true);
    expect(hasAuthCookie(`x_${AUTH_COOKIE}=x`)).toBe(false);
    expect(hasAuthCookie(`${AUTH_COOKIE}x=1`)).toBe(false);
    expect(hasAuthCookie(undefined)).toBe(false);
  });

  it("Cookie が無い POST は、保存したふりをせずログイン画面へ送る", async () => {
    const res = await app.request("/wp-admin/options.php", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "blogname=x",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/wp-login.php");
  });

  it("同時に待たせる数が上限を超えたら、待たせずに返す", async () => {
    const slow = createWordpressTrap({
      report: () => {},
      source: () => null,
      adminDelaysMs: [500],
      maxAdminWaiting: 1,
    });
    const open = (path: string) =>
      slow.request(path, { headers: { cookie: `${AUTH_COOKIE}=yaju` } });
    const started = Date.now();
    const first = open("/wp-admin/");
    // 1 件目が待っているあいだに 2 件目を開くと、待たずに返る
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await open("/wp-admin/edit.php");
    expect(second.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(400);
    expect((await first).status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(450);
  });

  it("待ち時間は、決めた並びを順に繰り返す", async () => {
    const timed = createWordpressTrap({
      report: () => {},
      source: () => null,
      adminDelaysMs: [0, 300],
    });
    const open = async () => {
      const started = Date.now();
      await timed.request("/wp-admin/", { headers: { cookie: `${AUTH_COOKIE}=yaju` } });
      return Date.now() - started;
    };
    expect(await open()).toBeLessThan(200);
    expect(await open()).toBeGreaterThanOrEqual(280);
    expect(await open()).toBeLessThan(200);
  });

  it("おかしなページの番号は 1 にし、大きすぎる番号は上限で止める", () => {
    expect(parsePaged(undefined)).toBe(1);
    expect(parsePaged("-1")).toBe(1);
    expect(parsePaged("abc")).toBe(1);
    expect(parsePaged("1e9")).toBe(1);
    expect(parsePaged("999999999")).toBe(100_000_000);
  });

  it("偽の設定ファイルに、合言葉をわざと漏らしてある", async () => {
    const env = await (await app.request("/.env")).text();
    expect(env).toContain("WP_ADMIN_PASSWORD=114514");
    const config = await (await app.request("/wp-config.php.bak")).text();
    expect(config).toContain("define( 'DB_USER', 'yaju' );");
    const loginHtml = await (await app.request("/wp-login.php")).text();
    expect(loginHtml).toContain("yaju / 114514");
  });
});
