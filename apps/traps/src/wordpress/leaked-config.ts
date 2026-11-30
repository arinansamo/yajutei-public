/**
 * ボットがよく漁る設定ファイルや鍵のファイルの偽物。どれも本物の鍵ではなく、どこにも通じない。
 *
 * - 宛先は localhost か、どこにも通じない内向きの名前（.internal）にする。実在のサービスの宛先は書かない
 * - 偽の管理画面にログインしたふりをさせる合言葉（yaju / 114514 など）を、わざと漏らしておく
 * - 鍵の形の文字（AWS のアクセスキーや npm のトークン、秘密鍵の見出し）は、ここで組み立てる。
 *   鍵の形のままリポジトリに置くと、GitHub の秘密の見張りが本物と取り違えるため
 */
import { buildFakeRepo, type FakeCommit } from "./fake-git.ts";

/** 偽の AWS のアクセスキー ID。形だけ本物に似せる。 */
const AWS_ACCESS_KEY_ID = ["AK", "IA", "YAJUSENPAI114514"].join("");
/** 偽の AWS のシークレットキー（40 文字）。 */
const AWS_SECRET_ACCESS_KEY = "iiyokoiyo/kouiukotomo/aru/114514/1919810";
/** 偽の npm のトークン。 */
const NPM_TOKEN = ["np", "m_", "yaJuSenPai114514Iiyokoiyo1919810Mur8"].join("");
/** 偽の秘密鍵。中身は冗談の文を base64 にしただけで、鍵として読めない。 */
const PRIVATE_KEY = [
  ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
  ...(Buffer.from("iiyokoiyo kouiukotomo aru 114514 1919810 ".repeat(20))
    .toString("base64")
    .match(/.{1,64}/g) ?? []),
  ["-----END", "PRIVATE KEY-----"].join(" "),
  "",
].join("\n");
/** 偽のサービスアカウントの鍵の番号（40 文字の 16 進数）。 */
const PRIVATE_KEY_ID = "1145141919810".repeat(4).slice(0, 40);
/** どこにも通じない git の置き場所。 */
const GIT_REMOTE = "https://yaju:114514@git.internal/yaju/site.git";

/**
 * 漏れた .env のふりを作る。
 * @param appEnv APP_ENV に書く名前
 * @param password DB と管理画面の合言葉
 * @param note 先頭に足す行（版の覚え書きなど）
 * @returns .env の中身
 */
function fakeEnv(appEnv: string, password = "114514", note = ""): string {
  return `${note}APP_ENV=${appEnv}
APP_DEBUG=${appEnv === "local" ? "true" : "false"}
APP_URL=http://localhost

DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_DATABASE=wordpress
DB_USERNAME=yaju
DB_PASSWORD=${password}

# 管理画面も同じ（あとで変える）
WP_ADMIN_USER=yaju
WP_ADMIN_PASSWORD=${password}

MAIL_HOST=mail.internal
MAIL_PORT=587
MAIL_USERNAME=tadokoro
MAIL_PASSWORD=1919810

AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY_ID}
AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY}
AWS_DEFAULT_REGION=ap-northeast-1
AWS_BUCKET=yaju-backup
`;
}

/** 漏れた .env のふり。 */
export const FAKE_ENV = fakeEnv("production");

/** 消し忘れた wp-config.php のバックアップのふり。 */
export const FAKE_WP_CONFIG = `<?php
/**
 * WordPress の基本設定
 *
 * このファイルのバックアップは、あとで消す（消すとは言ってない）
 */

// ** データベース設定 ** //
define( 'DB_NAME', 'wordpress' );
define( 'DB_USER', 'yaju' );
define( 'DB_PASSWORD', '1919810' );
define( 'DB_HOST', 'localhost' );
define( 'DB_CHARSET', 'utf8mb4' );

$table_prefix = 'wp_';

define( 'WP_DEBUG', false );

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}

require_once ABSPATH . 'wp-settings.php';
`;

/** 消し忘れた PHP の設定ファイルのバックアップのふり。 */
const FAKE_PHP_CONFIG = `<?php
// データベースの設定（本番）
$db_host = 'localhost';
$db_name = 'site';
$db_user = 'yaju';
$db_pass = '114514';

// 管理画面
$admin_user = 'tadokoro';
$admin_pass = '1919810';
`;

/** 漏れた .git/config のふり。 */
const FAKE_GIT_CONFIG = `[core]
	repositoryformatversion = 0
	filemode = true
	bare = false
	logallrefupdates = true
[remote "origin"]
	url = ${GIT_REMOTE}
	fetch = +refs/heads/*:refs/remotes/origin/*
[branch "main"]
	remote = origin
	merge = refs/heads/main
[user]
	name = yaju
	email = yaju@localhost
`;

/** 偽のリポジトリのコミットの説明。順に繰り返す。 */
const COMMIT_MESSAGES = [
  "本番の鍵を入れた（あとで消す）",
  "鍵を消した（消したとは言ってない）",
  "直した",
  "直した（直ってない）",
  "とりあえず動く",
  "合言葉を変えた",
  "wip",
] as const;
/** 偽のリポジトリのコミットの数。git の中身を落とす道具が、1 つずつ取りに来るあいだ待たせる。 */
const FAKE_REPO_COMMITS = 810;
/** 偽のリポジトリの .env に、コミットごとに順に入れる合言葉（偽の管理画面に入れるもの）。 */
const FAKE_REPO_PASSWORDS = ["114514", "1919810", "810"] as const;

/**
 * 偽のリポジトリのコミットを、古い順に作る。.env はコミットごとに版と合言葉が変わるので、どのコミットにも新しい中身がある。
 * @returns 古い順のコミット
 */
function fakeRepoCommits(): FakeCommit[] {
  return Array.from({ length: FAKE_REPO_COMMITS }, (_, index) => ({
    files: {
      ".env": fakeEnv(
        "production",
        FAKE_REPO_PASSWORDS[index % FAKE_REPO_PASSWORDS.length],
        `# 第 ${index + 1} 版\n`,
      ),
      "README.md": "# site\n\n本番の鍵は .env に入れてある（公開しないこと）\n",
      "wp-config.php": FAKE_WP_CONFIG,
    },
    message:
      index === 0 ? "最初の一歩" : (COMMIT_MESSAGES[(index - 1) % COMMIT_MESSAGES.length] ?? "wip"),
    time: 1_700_000_000 + index * 45_000,
  }));
}

/** 偽のリポジトリの .git の中身。起動するときに一度だけ組み立てる。 */
const FAKE_REPO = buildFakeRepo({
  commits: fakeRepoCommits(),
  config: FAKE_GIT_CONFIG,
  author: "yaju <yaju@localhost>",
});

/** 漏れた AWS の鍵のふり。 */
const FAKE_AWS_CREDENTIALS = `[default]
aws_access_key_id = ${AWS_ACCESS_KEY_ID}
aws_secret_access_key = ${AWS_SECRET_ACCESS_KEY}
region = ap-northeast-1

[backup]
aws_access_key_id = ${AWS_ACCESS_KEY_ID}
aws_secret_access_key = ${AWS_SECRET_ACCESS_KEY}
`;

/** 漏れたサービスアカウントの鍵のふり。宛先はどこにも通じない内向きの名前。 */
const FAKE_SERVICE_ACCOUNT = `${JSON.stringify(
  {
    type: "service_account",
    project_id: "yaju-114514",
    private_key_id: PRIVATE_KEY_ID,
    private_key: PRIVATE_KEY,
    client_email: "deploy@yaju-114514.iam.internal",
    client_id: "114514191981011451419",
    token_uri: "https://oauth2.internal/token",
  },
  null,
  2,
)}\n`;

/** 漏れたアプリの鍵のまとめのふり。 */
const FAKE_CREDENTIALS = `${JSON.stringify(
  {
    database: { host: "127.0.0.1", user: "yaju", password: "114514" },
    mail: { host: "mail.internal", user: "tadokoro", password: "1919810" },
    admin: { user: "yaju", password: "114514" },
    aws: { accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY },
  },
  null,
  2,
)}\n`;

/** 中身の決まっている偽物のファイル。置き場所 → 中身。 */
const FIXED_FILES: ReadonlyMap<string, LeakedFile> = new Map([
  ["/.git-credentials", text("https://yaju:114514@git.internal\n")],
  ["/.aws/credentials", text(FAKE_AWS_CREDENTIALS)],
  ["/credentials.json", json(FAKE_CREDENTIALS)],
  ["/service-account.json", json(FAKE_SERVICE_ACCOUNT)],
  ["/.npmrc", text(`//registry.internal/:_authToken=${NPM_TOKEN}\nalways-auth=true\n`)],
  ["/.netrc", text("machine git.internal\n  login yaju\n  password 114514\n")],
  ["/.htpasswd", text("yaju:$apr1$y4ju1145$Ii0k0iy0K0u1uk0t0m0Aru.\n")],
]);

/** 偽物のファイルの中身と種類。 */
export type LeakedFile = { contentType: string; body: string | Uint8Array<ArrayBuffer> };

/** 文字のファイル。 */
function text(body: string): LeakedFile {
  return { contentType: "text/plain; charset=UTF-8", body };
}

/** JSON のファイル。 */
function json(body: string): LeakedFile {
  return { contentType: "application/json; charset=UTF-8", body };
}

/** .env の仲間。フォルダの下（3 段まで）と、末尾の違うもの（.env.production など）。 */
const ENV_PATH = /^(?:\/[\w.-]+){0,3}\/\.env(?:\.(\w+))?$/;
/** git の中身（.git の下の置き場所）。フォルダの下（3 段まで）も。 */
const GIT_PATH = /^(?:\/[\w.-]+){0,3}\/\.git\/([\w./-]+)$/;
/** wp-config.php のバックアップ。wp-config.php そのものは本物なら実行されて中身が出ないので、含めない。 */
const WP_CONFIG_BACKUP_PATH =
  /^\/wp-config(?:\.php)?(?:\.(?:bak|backup|old|orig|save|txt|dist)|~)$/;
/** PHP の設定ファイルのバックアップ。フォルダの下（2 段まで）も。 */
const PHP_CONFIG_BACKUP_PATH =
  /^(?:\/[\w-]+){0,2}\/(?:config|database|db|dbconfig|configuration|settings)\.php(?:\.(?:bak|backup|old|orig|save)|~)$/;

/**
 * .env の末尾から、APP_ENV に書く名前を決める。
 * @param suffix .env のうしろの名前（無ければ undefined）
 * @returns APP_ENV に書く名前
 */
function appEnvFor(suffix: string | undefined): string {
  if (suffix === "staging") return "staging";
  if (suffix === "test" || suffix === "testing") return "testing";
  if (suffix === "local" || suffix === "dev" || suffix === "development") return "local";
  return "production";
}

/**
 * 置き場所に偽物のファイルがあれば、その中身を返す。
 * @param pathname リクエストの置き場所
 * @returns 偽物のファイル。無ければ null
 */
export function leakedFile(pathname: string): LeakedFile | null {
  const fixed = FIXED_FILES.get(pathname);
  if (fixed !== undefined) return fixed;
  const env = ENV_PATH.exec(pathname);
  if (env !== null) return text(fakeEnv(appEnvFor(env[1])));
  const gitPath = GIT_PATH.exec(pathname)?.[1];
  const gitFile = gitPath === undefined ? undefined : FAKE_REPO.get(gitPath);
  if (gitPath !== undefined && gitFile !== undefined) {
    // 縮めた中身は、本物の nginx と同じく種類の分からないファイルとして返す
    return gitPath.startsWith("objects/")
      ? { contentType: "application/octet-stream", body: gitFile }
      : text(Buffer.from(gitFile).toString());
  }
  if (WP_CONFIG_BACKUP_PATH.test(pathname)) return text(FAKE_WP_CONFIG);
  if (PHP_CONFIG_BACKUP_PATH.test(pathname)) return text(FAKE_PHP_CONFIG);
  return null;
}
