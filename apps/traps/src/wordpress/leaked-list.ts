import { type FakePerson, fakePerson } from "../fake-data.ts";

/** 流し始める番号の上限。 */
const FIRST_ROW_ID_LIMIT = 10_000_000;

/** 漏れた名簿のふりをするファイルの置き場所と、その書き方。ボットがよく探すバックアップの名前にする。 */
export const LEAKED_LIST_PATHS: ReadonlyMap<string, "csv" | "sql"> = new Map([
  ["/backup.sql", "sql"],
  ["/db.sql", "sql"],
  ["/database.sql", "sql"],
  ["/wp-content/backup-db/backup.sql", "sql"],
  ["/wp-content/uploads/customers.csv", "csv"],
  ["/customers.csv", "csv"],
]);

/** 1 行ごとの待ち時間（ミリ秒）。順に繰り返す。 */
export const ROW_INTERVALS_MS = [1919, 810] as const;

/** CSV の見出しの行。 */
const CSV_HEADER =
  "id,name,name_kana,gender,email,password,card_number,card_expiry,card_cvc,birth_date,prefecture,city,registered_at,last_login_at";

/**
 * CSV の1つの欄を書く。カンマや引用符を含むときだけ囲む。
 * @param value 欄の値
 * @returns CSV の欄
 */
function csvField(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * SQL の文字列を書く。
 * @param value 値
 * @returns SQL の文字列
 */
function sqlString(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

/** 1 人ぶんの欄を、見出しと同じ順に並べる。 */
function fields(person: FakePerson): (string | number)[] {
  return [
    person.id,
    person.name,
    person.nameKana,
    person.gender,
    person.email,
    person.password,
    person.cardNumber,
    person.cardExpiry,
    person.cardCvc,
    person.birthDate,
    person.prefecture,
    person.city,
    person.registeredAt,
    person.lastLoginAt,
  ];
}

/**
 * 名簿の最初に流す部分（見出しや、テーブルの作り）。
 * @param format ファイルの書き方
 * @returns 最初に流す文字
 */
export function leakedListHead(format: "csv" | "sql"): string {
  if (format === "csv") return `${CSV_HEADER}\n`;
  return `-- MySQL dump 10.13  Distrib 5.7.33, for Linux (x86_64)
--
-- Host: localhost    Database: wordpress
-- ------------------------------------------------------
-- 野獣邸 会員名簿（持ち出し厳禁。持ち出すとは言ってない）
-- Server version\t5.7.33-0ubuntu0.18.04.1

--
-- Table structure for table \`wp_customers\`
--

DROP TABLE IF EXISTS \`wp_customers\`;
CREATE TABLE \`wp_customers\` (
  \`id\` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  ${CSV_HEADER.split(",")
    .slice(1)
    .map((column) => `\`${column}\` varchar(255) NOT NULL`)
    .join(",\n  ")},
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

LOCK TABLES \`wp_customers\` WRITE;
`;
}

/**
 * 名簿の1行を書く。
 * @param format ファイルの書き方
 * @param id レコード番号
 * @returns 1 行（改行つき）
 */
export function leakedListRow(format: "csv" | "sql", id: number): string {
  const values = fields(fakePerson(id));
  if (format === "csv") return `${values.map(csvField).join(",")}\n`;
  const [first, ...rest] = values;
  return `INSERT INTO \`wp_customers\` VALUES (${first},${rest.map((value) => sqlString(String(value))).join(",")});\n`;
}

/**
 * 流し始めるレコード番号を決める。訪れるたびに違う人から始まるようにする。
 * @param random 0 以上 1 未満の数を返す関数
 * @returns 流し始める番号
 */
export function firstRowId(random: () => number = Math.random): number {
  // 本物の会員の名簿らしく、番号は 1000 万より下から始める（1 秒に 1 件ほどなので、上限には届かない）
  return 1 + Math.floor(random() * FIRST_ROW_ID_LIMIT);
}
