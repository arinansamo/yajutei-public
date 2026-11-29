/**
 * 部品の間で受け渡す値と型。罠・記録係・ダッシュボードが同じ定義を使う。
 */

/** 罠の種類の一覧。 */
export const TRAP_KINDS = ["wordpress", "ssh-tarpit", "ssh-shell"] as const;

/** 罠の種類。攻撃がどの罠に来たかを表す。 */
export type TrapKind = (typeof TRAP_KINDS)[number];
