import { describe, expect, it } from "vitest";
import { networkKey, sourceKey } from "./source-key.ts";

describe("同じ送り元として数えるための名前", () => {
  it("IPv4 は、アドレスそのもの", () => {
    expect(sourceKey("198.51.100.7")).toBe("198.51.100.7");
  });

  it("IPv6 は、同じ /64 の中なら同じ名前になる", () => {
    expect(sourceKey("2001:db8:0:1::1")).toBe("2001:db8:0:1::/64");
    expect(sourceKey("2001:db8:0:1:ffff:ffff:ffff:ffff")).toBe("2001:db8:0:1::/64");
    expect(sourceKey("2001:db8:0:1:a:b:c:d")).toBe("2001:db8:0:1::/64");
  });

  it("IPv6 は、/64 が違えば別の名前になる", () => {
    expect(sourceKey("2001:db8:0:2::1")).not.toBe(sourceKey("2001:db8:0:1::1"));
  });

  it("省略が先頭や末尾にあっても、正しく広げる", () => {
    expect(sourceKey("::1")).toBe("0:0:0:0::/64");
    expect(sourceKey("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(sourceKey("fe80::1:2:3:4")).toBe("fe80:0:0:0::/64");
  });
});

describe("広いまとまりとして数えるための名前", () => {
  it("IPv6 は、同じ /48 の中なら、/64 が違っても同じ名前になる", () => {
    expect(networkKey("2001:db8:5::1")).toBe("2001:db8:5::/48");
    expect(networkKey("2001:db8:5:ffff::1")).toBe(networkKey("2001:db8:5:1::2"));
  });

  it("IPv6 は、/48 が違えば別の名前になる", () => {
    expect(networkKey("2001:db8:6::1")).not.toBe(networkKey("2001:db8:5::1"));
  });

  it("IPv4 には広いまとまりを作らない", () => {
    expect(networkKey("192.0.2.1")).toBeNull();
  });
});
