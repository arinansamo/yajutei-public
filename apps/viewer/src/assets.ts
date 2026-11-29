/**
 * 来客の地球儀の組み立て済みのファイル（apps/dashboard を vite build した dist）を、決まったフォルダの中からだけ配る。
 *
 * 道筋に .. や \ を含むものや、フォルダの外を指すものは断る。種類の分からないファイルは配らない。
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

/** 配ってよいファイルの種類（拡張子ごと）。 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** 読み出したファイル。 */
export type Asset = {
  body: Uint8Array<ArrayBuffer>;
  contentType: string;
  /**
   * 名前に中身の印（ハッシュ）が入っていて、中身が変わると名前も変わるファイルか。
   * そうなら、ブラウザに長く取っておいてもらってよい
   */
  immutable: boolean;
};

/**
 * フォルダの中のファイルを読む。
 * @param dir 組み立て済みのファイルのフォルダ
 * @param requestPath 欲しいファイルの、フォルダからの道筋（"index.html"、"assets/index-abc123.js" など）
 * @returns ファイル。無いか、配ってはいけないものなら null
 */
export function readAsset(dir: string, requestPath: string): Asset | null {
  // 道筋をさかのぼるもの・\ を使うもの・隠しファイルは、フォルダの外や配るつもりの無いものを指しうるので断る
  if (
    requestPath === "" ||
    requestPath.includes("\\") ||
    requestPath.includes("\0") ||
    requestPath
      .split("/")
      .some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))
  ) {
    return null;
  }
  const root = path.resolve(dir);
  const file = path.resolve(root, requestPath);
  if (!file.startsWith(root + path.sep)) return null;
  const contentType = CONTENT_TYPES[path.extname(file).toLowerCase()];
  if (contentType === undefined) return null;
  const stat = statSync(file, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) return null;
  return {
    body: readFileSync(file),
    contentType,
    // vite build は assets/ の下に「名前-ハッシュ.拡張子」で書き出す
    immutable: requestPath.startsWith("assets/"),
  };
}
