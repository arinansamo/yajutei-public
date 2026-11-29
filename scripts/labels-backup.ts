import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

/**
 * GitHub リポジトリのラベルの現状を台帳 `.github/labels.jsonc` に取り込む。
 * 台帳が宣言（あるべき姿）で、こちらはリモートの現状を写し取る側。
 * ラベルを消すと全 issue から外れ、同名で作り直しても戻らないため、
 * 定義（名前・色・説明）をリポジトリに残す。台帳から GitHub への反映
 * （誤削除からの復元・編集の適用）は labels-apply が担う。
 */
export const LEDGER_PATH = path.join(".github", "labels.jsonc");

/** キーの並びはこの宣言順（name → color → description）で台帳に書かれる。 */
export const LabelSchema = z.strictObject({
  name: z.string().min(1),
  color: z.string().regex(/^[0-9a-fA-F]{6}$/),
  description: z.string().min(1),
});

export type Label = z.infer<typeof LabelSchema>;

/** 本文のチェックボックスから貼られるラベルと並び順。issue テンプレートと同じ順で書かれる。 */
const CHECKBOX_LABELS = [
  "UA-PC",
  "UA-SP",
  "data",
  "UIUX",
  "infrastructure",
  "safety",
  "tooling",
  "refactor",
];

/**
 * ラベル一覧から台帳の中身（JSONC 文字列）を組み立てる。
 * 区分（当てはまるもの → 汎用）ごとにコメント見出しを付け、区分内の並びも固定するので、
 * 同じラベル集合からは常に同じ文字列になる（git 差分は実際の変更のときだけ立つ）。
 * @param labels ラベル一覧（並びは問わない）
 * @returns 台帳ファイルの中身
 * @throws ラベルが1件も無いとき（空の台帳で上書きさせない）
 */
export function renderLedger(labels: Label[]): string {
  if (labels.length === 0) throw new Error("ラベルが0件です。空の台帳では上書きしません");

  const byName = (a: Label, b: Label) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "en");
  const checkbox = labels
    .filter((label) => CHECKBOX_LABELS.includes(label.name))
    .sort((a, b) => CHECKBOX_LABELS.indexOf(a.name) - CHECKBOX_LABELS.indexOf(b.name));
  const general = labels.filter((label) => !checkbox.includes(label)).sort(byName);

  const sections: [string, Label[]][] = [
    ["当てはまるもの（issue-labeler が本文のチェックボックスから自動で貼る）", checkbox],
    ["汎用（人間の起票窓口）", general],
  ];

  const lines = [
    "[",
    "  // 改名はこのファイルでしない——名前が照合キーなので apply には削除＋新設に見え、装着ゼロの新札が増えるだけ。",
    "  // 改名は `gh label edit 旧名 --name 新名`（装着を保つ）→ `pnpm labels:backup` で取り込む。",
  ];
  const entries = sections.flatMap(([heading, group]) =>
    group.length === 0
      ? []
      : [`  // ${heading}`, ...group.map((label) => indent(JSON.stringify(label, null, 2)))],
  );
  // 最後の要素だけカンマ無し。コメント行はカンマ付与の数勘定から除く
  let remaining = checkbox.length + general.length;
  for (const entry of entries) {
    const isLabel = !entry.trimStart().startsWith("//");
    if (isLabel) remaining--;
    lines.push(isLabel && remaining > 0 ? `${entry},` : entry);
  }
  lines.push("]", "");
  return lines.join("\n");
}

/**
 * 台帳ファイルの中身をラベル一覧に読み戻す。コメント行（`//` のみの行）を落として
 * JSON として解釈し、形を検証する。
 * @param content 台帳ファイルの中身
 * @returns ラベル一覧（台帳に書かれた順）
 */
export function parseLedger(content: string): Label[] {
  const json = content
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  return z.array(LabelSchema).parse(JSON.parse(json));
}

/**
 * 文字列の各行を2スペース下げる。
 * @param block 複数行の文字列
 * @returns 字下げ後の文字列
 */
function indent(block: string): string {
  return block
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function main() {
  // --limit の既定は30件で、超えた分は黙って欠ける。全量バックアップなので振り切る
  const out = execFileSync(
    "gh",
    ["label", "list", "--json", "name,color,description", "--limit", `${Number.MAX_SAFE_INTEGER}`],
    { encoding: "utf8" },
  );
  const labels = z.array(LabelSchema).parse(JSON.parse(out));
  writeFileSync(LEDGER_PATH, renderLedger(labels));
  console.log(`${labels.length} 件を ${LEDGER_PATH} に書き出しました`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
