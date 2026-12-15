import { execFileSync } from "node:child_process";
import { unescape as decodeUrl } from "node:querystring";

// 旧履歴を混ぜず、最初に検査して公開した履歴の続きだけを扱う。
const firstPublic = "6e22be56e5fe2914d9e8b8619ca34c25bd53d0b1";
const authors = new Set(["302474903+arinansamo@users.noreply.github.com", "noreply@github.com"]);
const allowed = new Set([...authors, "noreply@anthropic.com"]);
const mail =
  /(?<![\p{L}\p{N}_.!#$%&'*+/=?^{}|~-])(?:[\p{L}\p{N}_.!#$%&'*+/=?^{}|~-]+|"[^"\n]+")@(?:[\p{L}\p{N}_-]+\.)+\p{L}[\p{L}\p{N}_-]*/gu;
const sensitive = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_\w{30,}|AKIA[A-Z0-9]{16}/,
  /sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{25,}|xox[baprs]-[\w-]{10,}|ocid1\.[a-z]+\./,
  /https?:\/\/[^/\s:]+:[^/\s]+@/,
  /(?:password|token|api[_-]?key|secret)["']?\s*[:=]\s*["']?[a-z0-9_+/-]{12,}/i,
  /[a-z]:[\\/]+users[\\/]+[^\\/\s]+/i,
];
const privateFile =
  /^(?:\.env(?!\.example$)(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials(?:\.json)?|.*\.(?:pfx|p12|pem|key|kdbx|sqlite3?|db|bak|dump|zip|7z|tgz|tar|gz))$/is;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function git(...args: string[]): Buffer {
  return execFileSync("git", args, { maxBuffer: 16 * 1024 * 1024 });
}

// ログには検査にかかった文字列やファイル名を出さない。
function stop(oid: string, reason: string): never {
  console.error("公開を保留しました。", oid.slice(0, 12), reason);
  process.exit(1);
}

function decode(data: Buffer, oid: string): string {
  try {
    return utf8.decode(data);
  } catch {
    stop(oid, "文字コードまたはバイナリの確認が必要です");
  }
}

// URL 符号化・文字参照・全角表記で書かれたアドレスも検査する。
function normalize(text: string): string {
  return decodeUrl(text)
    .replace(/&amp;/g, "&")
    .replace(/&commat;/g, "@")
    .replace(/&period;/g, ".")
    .replace(/&#(x[\da-f]+|\d+);?/gi, (_, value: string) => {
      const code = /^x/i.test(value) ? Number.parseInt(value.slice(1), 16) : Number(value);
      return String.fromCodePoint(code <= 0x10ffff ? code : 0xfffd);
    })
    .normalize("NFKC");
}

function scan(oid: string, input: string): void {
  let text = input;
  if (text.includes("\0") || text.startsWith("version https://git-lfs.github.com/spec/")) {
    stop(oid, "バイナリまたは外部ファイルです");
  }
  for (let pass = 0; pass < 3; pass++) {
    if (sensitive.some((pattern) => pattern.test(text))) {
      stop(oid, "秘密情報または個人フォルダの候補があります");
    }
    if (text.includes("@")) {
      for (const [address] of text.matchAll(mail)) {
        if (!allowed.has(address.toLowerCase()))
          stop(oid, "許可していないメールアドレスの候補があります");
      }
    }
    const next = normalize(text);
    if (next === text) return;
    text = next;
  }
}

function checkTree(oid: string): void {
  const entries = decode(git("ls-tree", "-z", oid), oid);
  for (const entry of entries.split("\0")) {
    if (!entry) continue;
    const name = entry.slice(entry.indexOf("\t") + 1);
    scan(oid, name);
    if (entry.startsWith("160000 ") || privateFile.test(name)) {
      stop(oid, "公開を避けるファイル名または外部リポジトリです");
    }
  }
}

function checkAuthors(oid: string, commit: string): void {
  const header = commit.split("\n\n", 1)[0].split("\n");
  for (const field of ["author", "committer"]) {
    const lines = header.filter((line) => line.startsWith(`${field} `));
    const email = lines[0]?.match(/^[^<>]*<([^<>]+)> /)?.[1];
    if (lines.length !== 1 || !email || !authors.has(email)) {
      stop(oid, "作成者または確定者のアドレスを確認してください");
    }
  }
}

const [base, head] = process.argv.slice(2);
if (![base, head].every((id) => id && /^[a-f0-9]{40}$/.test(id))) {
  stop("", "対象のコミットを確認できません");
}
for (const [from, to] of [
  [firstPublic, base],
  [base, head],
]) {
  try {
    git("merge-base", "--is-ancestor", from, to);
  } catch {
    stop(to, "履歴のつながりを確認できません");
  }
}

// 最終差分だけでは途中で追加・削除された秘密情報を見落とすため、公開される全履歴を調べる。
const objects = git("rev-list", "--objects", "--no-object-names", head, `^${base}`).toString(
  "ascii",
);
for (const oid of objects.split("\n")) {
  if (!oid) continue;
  const kind = git("cat-file", "-t", oid).toString().trim();
  if (Number(git("cat-file", "-s", oid)) > 5_000_000)
    stop(oid, "サイズが大きいため個別確認が必要です");
  if (kind === "tree") {
    checkTree(oid);
  } else if (kind === "commit" || kind === "blob") {
    const text = decode(git("cat-file", kind, oid), oid);
    scan(oid, text);
    if (kind === "commit") checkAuthors(oid, text);
  } else {
    stop(oid, "未対応のオブジェクトです");
  }
}
console.log("公開検査を通過しました。", base.slice(0, 12), "→", head.slice(0, 12));
