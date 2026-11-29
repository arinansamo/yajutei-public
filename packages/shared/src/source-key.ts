/**
 * 「同じ送り元」として数えるための名前を、IP アドレスから作る。
 *
 * IPv4 はアドレスそのものにする。
 * IPv6 は、ふつう 1 つの契約に /64（先頭の 64 ビット）がまるごと配られ、その中でアドレスをいくらでも変えられる。
 * アドレスごとに数えると、1 人で上限を何度でもやり直せてしまうので、先頭の 64 ビットで数える。
 * @param ip 書き方をそろえた IP アドレス（記録の sourceIp）
 * @returns IPv4 ならそのまま、IPv6 なら "2001:db8:0:1::/64" のような /64 の書き方
 */
export function sourceKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const groups = expandIpv6(ip).slice(0, 4);
  // 先頭の 4 組を、ゼロを省いた短い形で書く（同じ /64 なら必ず同じ文字列になる）
  return `${groups.map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
}

/**
 * IPv6 の省略された書き方（"::"）を広げ、16 ビットずつ 8 組に分ける。
 * @param ip IPv6 アドレス
 * @returns 8 組の 16 進の文字列
 */
function expandIpv6(ip: string): string[] {
  const [head = "", tail] = ip.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const zeros = tail === undefined ? [] : Array(8 - front.length - back.length).fill("0");
  return [...front, ...zeros, ...back];
}
