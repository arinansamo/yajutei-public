/**
 * 決して通らない画像認証。パスワードの再設定の画面に置く。
 *
 * 答えるたびに問題が先へ進み、だんだんおかしくなる。最後まで行くと最初に戻る。
 * どの答えも正解として扱わない（正解を確かめる仕組みそのものを持たない）。
 * 画像はその場で SVG で作り、外のサービスには頼らない。
 */
import { escapeHtml } from "./pages.ts";

/** 問題の種類。 */
type Kind = "text" | "tiles" | "yesno";

/** 1 問ぶん。 */
type Stage = {
  /** 問題文 */
  question: string;
  kind: Kind;
  /** 答えたあとに出す、失敗の知らせ */
  failure: string;
  /** 崩した文字の画像を出すときの、崩し方の強さ。大きいほど読みにくい。無ければ画像を出さない */
  noise?: number;
  /** タイルの問題で並べる絵の名前 */
  tiles?: readonly string[];
};

/** 問題の並び。前から順に出し、最後の次は最初に戻る。 */
export const STAGES: readonly Stage[] = [
  {
    question: "画像の文字を入力してください。",
    kind: "text",
    noise: 1,
    failure: "大変恐れ入りますが、文字が正しくございません。もう一度お試しいただけますでしょうか。",
  },
  {
    question: "画像の文字を入力してください。",
    kind: "text",
    noise: 3,
    failure: "重ね重ね恐縮ですが、こちらも違うようでございます。やりますねぇ（やれていない）。",
  },
  {
    question: "信号機が写っている画像をすべて選んでください。",
    kind: "tiles",
    tiles: ["横断歩道", "自転車", "消火栓", "バス", "階段", "煙突", "ヤシの木", "橋", "車"],
    failure: "お選びいただいた画像に、信号機は写っておりません。はっきりわかんだね。",
  },
  {
    question: "人間であることを確認するため、次の計算の答えを入力してください: 1919 + 810",
    kind: "text",
    failure: "惜しゅうございます。お答えが違います（迫真）。",
  },
  {
    question: "確認のため、あなたの年齢と身分を入力してください。",
    kind: "text",
    failure: "（24歳、学生では）ございません。",
  },
  {
    question: "アイスティーが写っている画像をすべて選んでください。",
    kind: "tiles",
    tiles: ["麦茶", "コーヒー", "ほうじ茶", "緑茶", "紅茶", "ウーロン茶", "水", "牛乳", "麦茶"],
    failure: "お選びいただいたのは麦茶でございます。アイスティーは冷えておりますでしょうか。",
  },
  {
    question: "最後の確認です。あなたはロボットではありませんか？",
    kind: "yesno",
    failure:
      "大変申し訳ございません。確認できませんでした。お手数ですが、最初からやり直してくださいませ（そうだよ）。",
  },
];

/**
 * 受け取った問題の番号を、範囲に収めた整数にする。おかしな値なら最初の問題にする。
 * @param value フォームの値
 * @returns 0 以上 STAGES.length 未満の番号
 */
export function parseStage(value: unknown): number {
  // 数字だけの値に限る（"1.5" や "3abc" を途中まで読んで受け付けないように）
  const stage = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : Number.NaN;
  return Number.isInteger(stage) && stage >= 0 && stage < STAGES.length ? stage : 0;
}

/**
 * 次に出す問題の番号。最後の次は最初に戻る。
 * @param stage 今答えた問題の番号
 * @returns 次の番号
 */
export function nextStage(stage: number): number {
  return (stage + 1) % STAGES.length;
}

/** 読みにくい文字を外した、画像に描く文字。 */
const CAPTCHA_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * 崩した文字の画像を SVG で作る。
 * @param noise 崩し方の強さ
 * @param random 0 以上 1 未満の数を返す関数
 * @returns SVG
 */
export function captchaImage(noise: number, random: () => number): string {
  const between = (from: number, to: number) => from + random() * (to - from);
  const letters = Array.from({ length: 6 }, (_, i) => {
    const char = CAPTCHA_CHARS[Math.floor(random() * CAPTCHA_CHARS.length)] as string;
    const x = 18 + i * 28 + between(-4, 4);
    const y = 38 + between(-6, 6) * noise;
    const rotate = between(-25, 25) * noise;
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" transform="rotate(${rotate.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})" font-size="${(26 + between(-4, 6)).toFixed(0)}" font-family="serif">${char}</text>`;
  });
  const lines = Array.from({ length: 3 * noise }, () => {
    const points = [between(0, 200), between(0, 60), between(0, 200), between(0, 60)].map((n) =>
      n.toFixed(1),
    );
    return `<line x1="${points[0]}" y1="${points[1]}" x2="${points[2]}" y2="${points[3]}" stroke="#555" stroke-width="${between(1, 2.5).toFixed(1)}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60" viewBox="0 0 200 60"><rect width="200" height="60" fill="#eee"/>${letters.join("")}${lines.join("")}</svg>`;
}

/**
 * 問題の部分の HTML を作る。
 * @param stage 出す問題の番号
 * @param random 画像を作るための乱数
 * @returns HTML
 */
export function captchaBlock(stage: number, random: () => number): string {
  const { question, kind, noise, tiles = [] } = STAGES[stage] as Stage;
  const hidden = `<input type="hidden" name="captcha_stage" value="${stage}" />`;
  if (kind === "text") {
    const img =
      noise === undefined
        ? ""
        : `<img src="data:image/svg+xml;base64,${Buffer.from(captchaImage(noise, random)).toString("base64")}" width="200" height="60" alt="" />`;
    return `<div class="captcha"><p>${escapeHtml(question)}</p>${img}<input type="text" name="captcha_answer" class="input" value="" size="20" autocomplete="off" />${hidden}</div>`;
  }
  if (kind === "tiles") {
    const cells = tiles
      .map(
        (label, i) =>
          `<label class="captcha-tile"><input type="checkbox" name="captcha_tile" value="${i}" /> ${escapeHtml(label)}</label>`,
      )
      .join("");
    return `<div class="captcha"><p>${escapeHtml(question)}</p><div class="captcha-tiles">${cells}</div>${hidden}</div>`;
  }
  return `<div class="captcha"><p>${escapeHtml(question)}</p><label><input type="radio" name="captcha_answer" value="yes" /> はい</label> <label><input type="radio" name="captcha_answer" value="no" /> いいえ</label>${hidden}</div>`;
}

/**
 * 答えたあとに出す、失敗の知らせ。
 * @param stage 答えた問題の番号
 * @returns 知らせ
 */
export function captchaFailure(stage: number): string {
  return (STAGES[stage] as Stage).failure;
}
