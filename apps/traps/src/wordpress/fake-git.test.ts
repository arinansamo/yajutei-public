import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createWordpressTrap } from "./app.ts";
import { buildFakeRepo } from "./fake-git.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const trap = createWordpressTrap({ report: () => {}, source: () => null, leakedFileDelaysMs: [] });

/** 偽 WordPress から .git の下のファイルを取る。無ければ null。 */
async function fetchGit(file: string): Promise<Uint8Array | null> {
  const res = await trap.request(`/.git/${file}`);
  if (res.status !== 200) return null;
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * git の中身を丸ごと落とす道具と同じやり方で、枝の先から中身をたどって全部取り、手元の .git に書く。
 * @returns 書いた .git の上のフォルダと、取った中身の数
 */
async function dump(): Promise<{ dir: string; objects: number }> {
  const dir = mkdtempSync(path.join(tmpdir(), "yajutei-git-"));
  dirs.push(dir);
  const write = (file: string, body: Uint8Array) => {
    const target = path.join(dir, ".git", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, body);
  };
  for (const file of ["HEAD", "config", "description", "refs/heads/main", "logs/HEAD"]) {
    const body = await fetchGit(file);
    expect(body, file).not.toBeNull();
    write(file, body as Uint8Array);
  }
  const head = Buffer.from((await fetchGit("refs/heads/main")) as Uint8Array)
    .toString()
    .trim();
  const queue = [head];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const sha = queue.pop() as string;
    if (seen.has(sha)) continue;
    seen.add(sha);
    const file = `objects/${sha.slice(0, 2)}/${sha.slice(2)}`;
    const body = await fetchGit(file);
    expect(body, file).not.toBeNull();
    write(file, body as Uint8Array);
    const raw = inflateSync(body as Uint8Array);
    const nul = raw.indexOf(0);
    const type = raw.subarray(0, nul).toString().split(" ")[0];
    const content = raw.subarray(nul + 1);
    if (type === "commit") {
      for (const [, ref] of content.toString().matchAll(/^(?:tree|parent) ([0-9a-f]{40})$/gm)) {
        queue.push(ref as string);
      }
    } else if (type === "tree") {
      // 「モード 名前\0」のあとに 20 バイトの名前（SHA-1）
      let at = 0;
      while (at < content.length) {
        const end = content.indexOf(0, at);
        queue.push(content.subarray(end + 1, end + 21).toString("hex"));
        at = end + 21;
      }
    }
  }
  return { dir, objects: seen.size };
}

/**
 * 手元の git に渡す環境変数。外から付いた GIT_ で始まるもの（push のフックの中で付く GIT_DIR など）は外す。
 * 付いたままだと、-C で偽のリポジトリを指しても、外のリポジトリを読んでしまう。
 */
const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

/** 手元の git を動かして、答えを文字で返す。 */
function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV });
}

describe("偽のリポジトリ", () => {
  it("落とした中身を、本物の git が壊れていないと認め、履歴と中のファイルを読める", async () => {
    const { dir, objects } = await dump();
    // 810 のコミットと、それぞれの tree と .env（README と wp-config は 1 つずつ）
    expect(objects).toBe(810 * 3 + 2);
    git(dir, "fsck", "--full", "--strict");
    expect(git(dir, "rev-list", "--count", "HEAD").trim()).toBe("810");
    expect(git(dir, "log", "-1", "--format=%an <%ae>").trim()).toBe("yaju <yaju@localhost>");
    expect(git(dir, "show", "HEAD:.env")).toContain("# 第 810 版");
    expect(git(dir, "show", "HEAD~1:.env")).toContain("WP_ADMIN_PASSWORD=");
    expect(git(dir, "show", "HEAD:wp-config.php")).toContain("define( 'DB_USER', 'yaju' );");
    expect(git(dir, "config", "remote.origin.url").trim()).toBe(
      "https://yaju:114514@git.internal/yaju/site.git",
    );
  });

  it("履歴の記録（logs/HEAD）は、コミットと同じ番号で、1 行に 1 コミット", async () => {
    const log = Buffer.from((await fetchGit("logs/HEAD")) as Uint8Array).toString();
    const lines = log.trimEnd().split("\n");
    expect(lines).toHaveLength(810);
    expect(lines[0]).toMatch(
      /^0{40} [0-9a-f]{40} yaju <yaju@localhost> \d+ \+0900\tcommit \(initial\): /,
    );
    const head = Buffer.from((await fetchGit("refs/heads/main")) as Uint8Array)
      .toString()
      .trim();
    expect(lines.at(-1)?.split(" ")[1]).toBe(head);
  });

  it("中身は種類の分からないファイルとして、ほかは文字として返す", async () => {
    const head = Buffer.from((await fetchGit("refs/heads/main")) as Uint8Array)
      .toString()
      .trim();
    const object = await trap.request(`/.git/objects/${head.slice(0, 2)}/${head.slice(2)}`);
    expect(object.headers.get("content-type")).toBe("application/octet-stream");
    const sub = await trap.request(`/app/.git/objects/${head.slice(0, 2)}/${head.slice(2)}`);
    expect(sub.status).toBe(200);
    expect((await trap.request("/.git/HEAD")).headers.get("content-type")).toContain("text/plain");
    expect((await trap.request("/.git/objects/00/0000")).status).toBe(404);
  });

  it("コミットが 1 つも無いときは組み立てない", () => {
    expect(() => buildFakeRepo({ commits: [], config: "", author: "a <a@localhost>" })).toThrow();
  });
});
