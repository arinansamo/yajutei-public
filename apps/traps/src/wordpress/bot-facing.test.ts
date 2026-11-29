/**
 * ボットの判定に使われる応答は、冗談を入れずに本物の WordPress と同じに保つ。
 * 人の目に入る文言を変えるときに、ここまで変えてしまわないための見張り。
 */
import { describe, expect, it } from "vitest";
import { createWordpressTrap } from "./app.ts";
import { loginError } from "./pages.ts";

const app = createWordpressTrap({ report: () => {}, source: () => null });

/** フォームを送る。 */
function post(path: string, body: string, contentType = "application/x-www-form-urlencoded") {
  return app.request(path, { method: "POST", headers: { "content-type": contentType }, body });
}

describe("ボットの判定に使われる応答", () => {
  it("ログインの失敗の知らせは、本物の文言（中のリンクも）のまま", () => {
    expect(loginError("admin")).toBe(
      '<strong>エラー</strong>: ユーザー名 <strong>admin</strong> のパスワードが間違っています。 <a href="/wp-login.php?action=lostpassword">パスワードをお忘れですか ?</a>',
    );
    expect(loginError("")).toBe("<strong>エラー</strong>: ユーザー名欄が空です。");
  });

  it("実際のログインの応答にも、本物の失敗の知らせがそのまま入る", async () => {
    const res = await post("/wp-login.php", "log=admin&pwd=x");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-powered-by")).toBe("PHP/7.4.3");
    expect(await res.text()).toContain(`<div id="login_error">${loginError("admin")}<br /></div>`);
  });

  it("XML-RPC の応答は本物の文言のまま", async () => {
    const get = await app.request("/xmlrpc.php");
    expect(get.status).toBe(405);
    expect(get.headers.get("x-powered-by")).toBe("PHP/7.4.3");
    expect(await get.text()).toBe("XML-RPC server accepts POST requests only.");
    const res = await post("/xmlrpc.php", "<methodCall></methodCall>", "text/xml");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-powered-by")).toBe("PHP/7.4.3");
    expect(res.headers.get("content-type")).toBe("text/xml; charset=UTF-8");
    const xml = await res.text();
    expect(xml).toContain("<int>403</int>");
    expect(xml).toContain("<string>ユーザー名またはパスワードが間違っています。</string>");
  });

  it("状態コードと X-Powered-By は本物の WordPress と同じ", async () => {
    const cases: [string, number][] = [
      ["/", 200],
      ["/wp-login.php", 200],
      ["/wp-admin/", 302],
      ["/readme.html", 200],
      ["/robots.txt", 200],
      ["/okujou/", 404],
      ["/wp-json/", 200],
      ["/wp-json/wp/v2/users", 200],
    ];
    for (const [path, status] of cases) {
      const res = await app.request(path);
      expect(res.status, path).toBe(status);
      expect(res.headers.get("x-powered-by"), path).toBe("PHP/7.4.3");
    }
  });

  it("readme の版の行は、版を読み取るボットのために本物の形のまま", async () => {
    const html = await (await app.request("/readme.html")).text();
    expect(html).toMatch(/<br \/> バージョン \d+\.\d+\.\d+<\/h1>/);
  });
});
