/**
 * 罠に届いた名前と合言葉が、ログインのつもりで打たれた文字かどうかを見分ける。
 *
 * Telnet の罠は、届いた 1 行目を名前、2 行目を合言葉として受け取る。そこへ、TLS でつなぎに来た客の挨拶（バイナリ）や、
 * ウェブのつもりで来た客のリクエスト（GET / HTTP/1.1 と Host: …）が届くと、それがそのまま組み合わせに見えてしまう。
 * 罠が名前を受け取るときと、ログインの番付に足すときの両方で、同じ決まりで弾く。
 */

/** タブの文字の番号。制御文字のうち、これだけは打たれた文字に入れる。 */
const TAB = 0x09;
/** UTF-8 として読めなかったバイトの置き換え文字の番号。 */
const REPLACEMENT = 0xfffd;

/**
 * 打たれた文字には入らないものを含むか: タブを除く制御文字（0x00〜0x1F と DEL）と、UTF-8 として読めなかったバイトの置き換え文字。
 * TLS の挨拶は 0x16 0x03 で始まり、途中にも 0x00 などを含むので、ここで弾ける
 * @param text 調べる文字
 * @returns 含めば true
 */
function hasUntyped(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== TAB) || code === 0x7f || code === REPLACEMENT) return true;
  }
  return false;
}

/** HTTP のリクエストの 1 行目（GET / HTTP/1.1 など）。 */
const HTTP_REQUEST_LINE = /^[A-Z]{3,10} \S+ HTTP\/\d/;

/**
 * 名前として受け取ってよい文字か。空の文字列は、名前としては受け取らない（呼ぶ側で聞き直す）ので、ここでは問わない。
 * @param text 1 行ぶんの文字（前後の空白を落としたもの）
 * @returns 打たれた文字で、HTTP のリクエストでもなければ true
 */
export function isTypedUsername(text: string): boolean {
  return !hasUntyped(text) && !HTTP_REQUEST_LINE.test(text);
}

/**
 * 合言葉として受け取ってよい文字か。空の合言葉は、そのまま組み合わせとして受け取る。
 * @param text 1 行ぶんの文字（前後の空白を落としたもの）
 * @returns 打たれた文字なら true
 */
export function isTypedPassword(text: string): boolean {
  return !hasUntyped(text);
}
