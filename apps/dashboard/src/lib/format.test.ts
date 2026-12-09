import { describe, expect, it } from "vitest";
import { trapLink } from "./format";

describe("trapLink", () => {
  it("偽 WordPress は、地球儀と同じ住所の 80 番を指す", () => {
    expect(trapLink("wordpress", "100.64.0.1")).toBe("http://100.64.0.1/");
    expect(trapLink("wordpress", "example.test")).toBe("http://example.test/");
  });

  it("ブラウザーで開くものでない罠と、住所が分からないときは、リンクにしない", () => {
    expect(trapLink("ssh-tarpit", "100.64.0.1")).toBeNull();
    expect(trapLink("telnet", "100.64.0.1")).toBeNull();
    expect(trapLink("unknown", "100.64.0.1")).toBeNull();
    expect(trapLink("wordpress", "")).toBeNull();
  });
});
