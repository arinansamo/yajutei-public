import { describe, expect, it } from "vitest";
import { isTypedPassword, isTypedUsername } from "./login-text.ts";

describe("ログインのつもりで打たれた文字かを見分ける", () => {
  it.each(["root", "admin", "Administrator", "user name", "管理者", "a\tb", "Win1doW$"])(
    "名前 %j は受け取る",
    (text) => {
      expect(isTypedUsername(text)).toBe(true);
    },
  );

  it.each([
    ["TLS の挨拶", "\u0016\u0003\u0001\u0000{\u0001"],
    ["0x00 を含む", "ro\u0000ot"],
    ["DEL を含む", "root\u007f"],
    ["読めなかったバイト", "ro�ot"],
    ["HTTP のリクエスト", "GET / HTTP/1.1"],
    ["HTTP のリクエスト（ほかのメソッド）", "OPTIONS * HTTP/1.0"],
  ])("名前が%sなら受け取らない", (_label, text) => {
    expect(isTypedUsername(text)).toBe(false);
  });

  it("合言葉は、空でも、HTTP の見出しの形でも、打たれた文字なら受け取る", () => {
    expect(isTypedPassword("")).toBe(true);
    expect(isTypedPassword("Host: 192.0.2.1:23")).toBe(true);
    expect(isTypedPassword("7ujMko0admin")).toBe(true);
  });

  it("合言葉に制御文字や読めなかったバイトがあれば受け取らない", () => {
    expect(isTypedPassword("\u0013\u0001")).toBe(false);
    expect(isTypedPassword("pass�")).toBe(false);
  });
});
