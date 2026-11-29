import { describe, expect, it } from "vitest";
import { labelOf } from "./label.ts";

/** HTTP の来客の札。 */
function http(method: string, path: string, triedLogin = false) {
  return labelOf({ method, path, triedLogin });
}

describe("攻撃らしさの札", () => {
  it("ログインの試みがあれば、どこを叩いていても「攻撃」", () => {
    expect(http("GET", "/", true)).toBe("攻撃");
    // SSH の時間稼ぎのように HTTP でない罠でも、ログインを試していれば攻撃
    expect(labelOf({ method: null, path: null, triedLogin: true })).toBe("攻撃");
  });

  it("管理画面・設定ファイル・よく狙われる住所は「攻撃」", () => {
    for (const [method, path] of [
      ["POST", "/wp-login.php"],
      ["POST", "/xmlrpc.php"],
      ["GET", "/xmlrpc.php"],
      ["GET", "/.env"],
      ["GET", "/app/.env.production"],
      ["GET", "/.git/config"],
      ["GET", "/wp-config.php.bak"],
      ["GET", "/wp-admin/"],
      ["GET", "/admin"],
      ["GET", "/administrator/index.php"],
      ["GET", "/phpMyAdmin/"],
      ["GET", "/cgi-bin/luci"],
      ["GET", "/shell.php"],
      ["GET", "/wp-content/plugins/x/upload.php?cmd=id"],
      ["GET", "/static/../../etc/passwd"],
      ["GET", "/static/..%2f..%2fetc/passwd"],
      ["GET", "/static/%252e%252e%252fetc/passwd"],
      ["GET", "/static/..\\windows\\win.ini"],
    ] as const) {
      expect(http(method, path), `${method} ${path}`).toBe("攻撃");
    }
  });

  it("/ や /robots.txt、/favicon.ico を見ただけなら「下見」", () => {
    expect(http("GET", "/")).toBe("下見");
    expect(http("HEAD", "/")).toBe("下見");
    expect(http("GET", "/robots.txt")).toBe("下見");
    expect(http("get", "/favicon.ico")).toBe("下見");
    expect(http("GET", "/?utm=1")).toBe("下見");
  });

  it("それ以外は「その他」", () => {
    expect(http("GET", "/wp-login.php")).toBe("その他");
    expect(http("GET", "/index.php")).toBe("その他");
    expect(http("GET", "/wp-admin/css/login.min.css")).toBe("その他");
    expect(http("GET", "/readme.html")).toBe("その他");
    expect(http("GET", "/wp-json/wp/v2/users")).toBe("その他");
    expect(http("POST", "/")).toBe("その他");
    // 戻せない % の書き方でも落ちない
    expect(http("GET", "/%E0%A4%A")).toBe("その他");
    // SSH の時間稼ぎのように、叩いたページもログインも無いもの
    expect(labelOf({ method: null, path: null, triedLogin: false })).toBe("その他");
  });
});
