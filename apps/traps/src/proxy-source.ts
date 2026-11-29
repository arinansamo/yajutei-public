import { isIP } from "node:net";
import type { Source } from "./wordpress/app.ts";

/**
 * 前に置いた nginx が付ける X-Real-IP と X-Real-Port から、攻撃元を読む。
 *
 * nginx は攻撃者が送ってきた同じ名前のヘッダーを自分の値で上書きするので、nginx の後ろでだけ信じてよい。
 * 罠を直接世界に開くときにこれを使うと、攻撃者が攻撃元を好きに書き換えられてしまう。
 * @param ip X-Real-IP の値
 * @param port X-Real-Port の値
 * @returns 攻撃元。どちらかが無いか、IP アドレスの形でないか、ポートが 1〜65535 の整数でなければ null
 */
export function sourceFromProxyHeaders(
  ip: string | undefined,
  port: string | undefined,
): Source | null {
  if (ip === undefined || isIP(ip) === 0) return null;
  if (port === undefined || !/^\d{1,5}$/.test(port)) return null;
  const portNumber = Number(port);
  if (portNumber < 1 || portNumber > 65535) return null;
  return { ip, port: portNumber };
}
