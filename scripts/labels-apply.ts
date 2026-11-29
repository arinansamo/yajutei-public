import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { type Label, LEDGER_PATH, parseLedger } from "./labels-backup.ts";

/**
 * ラベル台帳（labels.jsonc）を GitHub へ反映する CLI。台帳が宣言（あるべき姿）で、
 * 誤削除からの復元（台帳にあってリモートに無い＝作成で蘇る）も、台帳で編集した
 * 色・説明の適用も、この口が担う。やるのは「作成」と「更新」だけで、**削除と改名はしない**——
 * ラベルの削除は全 issue から装着を外し、作り直しても戻らないため、この script には
 * delete の経路そのものを置かない（issue からラベルが外れる操作が構造的に存在しない）。
 * 台帳に無いリモートのラベルは報告するだけ。既定は dry-run で、反映は --execute を明示したときだけ。
 * 改名だけは台帳経由では不可（名前が照合キーで、削除＋新設と区別できない）。
 * 改名は `gh label edit 旧名 --name 新名`（装着を保つ）→ `pnpm labels:backup` で取り込む。
 */

/** 反映の計画。remoteOnly は情報表示のみで、操作の対象には決してならない。 */
export type ApplyPlan = {
  /** 台帳にあってリモートに無い＝作成する。 */
  create: Label[];
  /** 名前が一致し色か説明が違う＝更新する。 */
  update: { name: string; from: Label; to: Label }[];
  /** リモートにだけある＝触らず報告する。 */
  remoteOnly: string[];
};

/**
 * 台帳とリモートの現状から反映の計画を立てる（純粋な突き合わせ。名前が照合キー）。
 * @param ledger 台帳のラベル一覧
 * @param remote リモートの現在のラベル一覧
 * @returns 反映の計画
 */
export function planApply(ledger: Label[], remote: Label[]): ApplyPlan {
  const remoteByName = new Map(remote.map((label) => [label.name, label]));
  const ledgerNames = new Set(ledger.map((label) => label.name));

  const create: Label[] = [];
  const update: ApplyPlan["update"] = [];
  for (const wanted of ledger) {
    const current = remoteByName.get(wanted.name);
    if (current === undefined) {
      create.push(wanted);
    } else if (current.color !== wanted.color || current.description !== wanted.description) {
      update.push({ name: wanted.name, from: current, to: wanted });
    }
  }
  const remoteOnly = remote.map((label) => label.name).filter((name) => !ledgerNames.has(name));
  return { create, update, remoteOnly };
}

function main() {
  const execute = process.argv.slice(2).includes("--execute");

  const ledger = parseLedger(readFileSync(LEDGER_PATH, "utf8"));
  const out = execFileSync(
    "gh",
    ["label", "list", "--json", "name,color,description", "--limit", `${Number.MAX_SAFE_INTEGER}`],
    { encoding: "utf8" },
  );
  const remote = JSON.parse(out) as Label[];

  const plan = planApply(ledger, remote);
  for (const label of plan.create) {
    console.log(`作成: ${label.name}（#${label.color} / ${label.description}）`);
  }
  for (const { name, from, to } of plan.update) {
    console.log(
      `更新: ${name}（#${from.color} / ${from.description} → #${to.color} / ${to.description}）`,
    );
  }
  for (const name of plan.remoteOnly) {
    console.log(`台帳に無いラベルがリモートに残っています（触りません）: ${name}`);
  }
  if (plan.create.length === 0 && plan.update.length === 0) {
    console.log("台帳とリモートは一致しています（作成・更新なし）");
    return;
  }
  if (!execute) {
    console.log("\ndry-run です。反映するには --execute を付けてください");
    return;
  }

  for (const label of plan.create) {
    execFileSync("gh", [
      "label",
      "create",
      label.name,
      "--color",
      label.color,
      "--description",
      label.description,
    ]);
    console.log(`作成しました: ${label.name}`);
  }
  for (const { name, to } of plan.update) {
    execFileSync("gh", [
      "label",
      "edit",
      name,
      "--color",
      to.color,
      "--description",
      to.description,
    ]);
    console.log(`更新しました: ${name}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
