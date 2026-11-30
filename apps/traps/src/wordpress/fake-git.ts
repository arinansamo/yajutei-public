/**
 * 偽のリポジトリの .git の中身を、本物の git が読める形でメモリの上に組み立てる。
 *
 * 中身（blob・tree・commit）は本物の git と同じく、「種類 大きさ\0中身」を zlib で縮めたもので、
 * 名前は縮める前の SHA-1。git の中身を丸ごと落とす道具が、そのまま読んで取り出せる。
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

/** 1 つのコミット。 */
export type FakeCommit = {
  /** そのコミットのファイル（名前 → 中身）。フォルダは使わない */
  files: Readonly<Record<string, string>>;
  /** コミットの説明 */
  message: string;
  /** コミットした時刻（UNIX 時間の秒） */
  time: number;
};

/** 偽のリポジトリを組み立てる決まり。 */
export type FakeRepoOptions = {
  /** 古い順のコミット。1 つ以上 */
  commits: readonly FakeCommit[];
  /** .git/config の中身 */
  config: string;
  /** コミットした人（"名前 <メール>"） */
  author: string;
  /** 枝の名前 */
  branch?: string;
};

/** 組み立てた .git の中身。.git の下の置き場所（"HEAD"・"objects/ab/cdef…" など）→ 中身。 */
export type FakeRepo = ReadonlyMap<string, Uint8Array<ArrayBuffer>>;

/** 時差。日本時間に見せる。 */
const TIMEZONE = "+0900";

/**
 * 偽のリポジトリを組み立てる。
 * @param options コミットや設定
 * @returns .git の下の置き場所 → 中身
 */
export function buildFakeRepo({
  commits,
  config,
  author,
  branch = "main",
}: FakeRepoOptions): FakeRepo {
  if (commits.length === 0)
    throw new Error("コミットが 1 つも無いと、リポジトリを組み立てられません");
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  /** 中身を 1 つ足し、名前（SHA-1 の 16 進）を返す。同じ中身は同じ名前になるので、1 つにまとまる */
  const addObject = (type: "blob" | "tree" | "commit", body: Uint8Array): string => {
    const raw = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
    const sha = createHash("sha1").update(raw).digest("hex");
    const path = `objects/${sha.slice(0, 2)}/${sha.slice(2)}`;
    if (!files.has(path)) files.set(path, new Uint8Array(deflateSync(raw)));
    return sha;
  };

  const log: string[] = [];
  let parent: string | null = null;
  for (const [index, commit] of commits.entries()) {
    // tree の並びは名前の順（本物の git と同じ）。ファイルはすべて 100644
    const entries = Object.entries(commit.files)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, content]) => {
        const sha = addObject("blob", Buffer.from(content));
        return Buffer.concat([Buffer.from(`100644 ${name}\0`), Buffer.from(sha, "hex")]);
      });
    const tree = addObject("tree", Buffer.concat(entries));
    const stamp = `${author} ${commit.time} ${TIMEZONE}`;
    const body = [
      `tree ${tree}`,
      ...(parent === null ? [] : [`parent ${parent}`]),
      `author ${stamp}`,
      `committer ${stamp}`,
      "",
      commit.message,
      "",
    ].join("\n");
    const sha = addObject("commit", Buffer.from(body));
    const kind = index === 0 ? "commit (initial)" : "commit";
    log.push(`${parent ?? "0".repeat(40)} ${sha} ${stamp}\t${kind}: ${commit.message}`);
    parent = sha;
  }
  const head = parent as string;
  const last = commits[commits.length - 1] as FakeCommit;
  const logText = `${log.join("\n")}\n`;
  const text = (value: string) => new Uint8Array(Buffer.from(value));
  files.set("HEAD", text(`ref: refs/heads/${branch}\n`));
  files.set("config", text(config));
  files.set(
    "description",
    text("Unnamed repository; edit this file 'description' to name the repository.\n"),
  );
  files.set(`refs/heads/${branch}`, text(`${head}\n`));
  files.set(
    "packed-refs",
    text(`# pack-refs with: peeled fully-peeled sorted \n${head} refs/heads/${branch}\n`),
  );
  files.set("ORIG_HEAD", text(`${head}\n`));
  files.set("COMMIT_EDITMSG", text(`${last.message}\n`));
  files.set("logs/HEAD", text(logText));
  files.set(`logs/refs/heads/${branch}`, text(logText));
  return files;
}
