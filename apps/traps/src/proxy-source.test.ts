import { describe, expect, it } from "vitest";
import { sourceFromProxyHeaders } from "./proxy-source.ts";

describe("nginx が付けたヘッダーから攻撃元を読む", () => {
  it("IP とポートがそろっていれば、そのまま返す", () => {
    expect(sourceFromProxyHeaders("203.0.113.9", "50000")).toEqual({
      ip: "203.0.113.9",
      port: 50000,
    });
    expect(sourceFromProxyHeaders("2001:db8::1", "1")).toEqual({ ip: "2001:db8::1", port: 1 });
  });

  it("どちらかが無ければ、記録しないように null を返す", () => {
    expect(sourceFromProxyHeaders(undefined, "50000")).toBeNull();
    expect(sourceFromProxyHeaders("", "50000")).toBeNull();
    expect(sourceFromProxyHeaders("203.0.113.9", undefined)).toBeNull();
  });

  it("IP アドレスの形でなければ null を返す", () => {
    for (const ip of [
      "localhost",
      "203.0.113",
      "203.0.113.256",
      "<script>",
      "203.0.113.9, 10.0.0.1",
    ]) {
      expect(sourceFromProxyHeaders(ip, "50000")).toBeNull();
    }
  });

  it("ポートが 1〜65535 の整数でなければ null を返す", () => {
    for (const port of ["0", "65536", "99999", "-1", "1.5", "80abc", "", " 80"]) {
      expect(sourceFromProxyHeaders("203.0.113.9", port)).toBeNull();
    }
  });
});
