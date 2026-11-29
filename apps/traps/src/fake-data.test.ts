import { describe, expect, it } from "vitest";
import { FAMOUS_NAMES, fakePerson, luhnCheckDigit, MAX_FAKE_ID } from "./fake-data.ts";

/**
 * 使ってよいメールのドメイン。本体の一覧とは別に、ここに直接書く
 * （本体の一覧に実在のドメインを足しても、このテストで止まるように）。
 */
const ALLOWED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.net",
  "example.org",
  "example.jp",
  ...Array.from({ length: 10 }, (_, i) => `example${i}.jp`),
]);

/** 1件が持ってよい項目。項目が増えたら、ここで止まって人の目で見直す。 */
const ALLOWED_KEYS = [
  "id",
  "name",
  "nameKana",
  "gender",
  "email",
  "password",
  "cardNumber",
  "cardExpiry",
  "cardCvc",
  "birthDate",
  "prefecture",
  "city",
  "registeredAt",
  "lastLoginAt",
];

/** 本体とは別に書いた、番号全体のチェック数字が合っているかの判定。 */
function passesLuhn(number: string): boolean {
  const digits = [...number].reverse().map(Number);
  const sum = digits.reduce((total, digit, index) => {
    if (index % 2 === 0) return total + digit;
    const doubled = digit * 2;
    return total + (doubled > 9 ? doubled - 9 : doubled);
  }, 0);
  return sum % 10 === 0;
}

/** 端と、散らばった番号をまとめて試す。 */
const SAMPLE_IDS = [
  1,
  2,
  3,
  65_535,
  65_536,
  0x7fff_ffff,
  0x8000_0000,
  MAX_FAKE_ID - 1,
  MAX_FAKE_ID,
  ...Array.from({ length: 20_000 }, (_, i) => 1 + ((i * 2_654_435_761) % MAX_FAKE_ID)),
];

describe("fakePerson", () => {
  it("同じ番号からは毎回同じ人が出る", () => {
    for (const id of SAMPLE_IDS.slice(0, 500)) {
      expect(fakePerson(id)).toEqual(fakePerson(id));
    }
  });

  it("番号が違えば、ほとんど違う人が出る", () => {
    // でたらめに作るパスワードとカードは比べずに、人の見た目だけで比べる
    const people = SAMPLE_IDS.slice(0, 10_000).map((id) => {
      const { name, email, birthDate, prefecture, registeredAt } = fakePerson(id);
      return JSON.stringify({ name, email, birthDate, prefecture, registeredAt });
    });
    expect(new Set(people).size).toBeGreaterThan(people.length * 0.99);
  });

  it("メールアドレスは予約済みのドメインだけを使う", () => {
    for (const id of SAMPLE_IDS) {
      const parts = fakePerson(id).email.split("@");
      expect(parts).toHaveLength(2);
      expect(ALLOWED_EMAIL_DOMAINS.has(parts[1] as string)).toBe(true);
    }
  });

  it("カード番号は本物の形をしているが、チェック数字が必ず合わない", () => {
    for (const id of SAMPLE_IDS) {
      const { cardNumber, cardExpiry, cardCvc } = fakePerson(id);
      expect(cardNumber).toMatch(/^(4\d{15}|5[135]\d{14}|35(28|40|66)\d{12})$/);
      expect(passesLuhn(cardNumber)).toBe(false);
      expect(cardExpiry).toMatch(/^(0[1-9]|1[0-2])\/\d{2}$/);
      expect(cardCvc).toMatch(/^\d{3}$/);
    }
  });

  it("Luhn のチェック数字を正しく求める", () => {
    // 決済会社が公開しているテスト用の番号は、チェック数字が合っている
    expect(luhnCheckDigit("424242424242424")).toBe(2);
    expect(luhnCheckDigit("555555555555444")).toBe(4);
    expect(luhnCheckDigit("353011133330000")).toBe(0);
  });

  it("カード以外の項目に、電話番号や口座番号に見える数字の並びを入れない", () => {
    for (const id of SAMPLE_IDS) {
      const {
        id: _id,
        password: _password,
        cardNumber: _cardNumber,
        cardExpiry: _cardExpiry,
        cardCvc: _cardCvc,
        birthDate: _birthDate,
        registeredAt: _registeredAt,
        lastLoginAt: _lastLoginAt,
        ...rest
      } = fakePerson(id);
      for (const value of Object.values(rest)) {
        // 9 桁以上の数字の並び（電話・口座・個人番号）と、ハイフン区切りの電話番号の形
        expect(value).not.toMatch(/\d{9,}/);
        expect(value).not.toMatch(/\d{2,4}-\d{2,4}-\d{3,4}/);
      }
    }
  });

  it("住所は都道府県と市までで、町名や番地を持たない", () => {
    for (const id of SAMPLE_IDS.slice(0, 2_000)) {
      const person = fakePerson(id);
      expect(person.prefecture).toMatch(/^(北海道|東京都|京都府|大阪府|.{2,3}県)$/);
      expect(person.city).toMatch(/^[^\d]+[市区]$/);
      expect(Object.keys(person).sort()).toEqual([...ALLOWED_KEYS].sort());
    }
  });

  it("日付の並びが本物らしい（生年月日 < 登録日時 <= 最終ログイン日時）", () => {
    for (const id of SAMPLE_IDS.slice(0, 2_000)) {
      const person = fakePerson(id);
      expect(Date.parse(person.birthDate)).toBeLessThan(Date.parse(person.registeredAt));
      expect(Date.parse(person.registeredAt)).toBeLessThanOrEqual(Date.parse(person.lastLoginAt));
    }
  });

  it("よく知られた人と同じ氏名を出さない", () => {
    for (const id of SAMPLE_IDS) {
      expect(FAMOUS_NAMES.has(fakePerson(id).name)).toBe(false);
    }
  });

  it("登録した時点で 18 歳以上になっている", () => {
    for (const id of SAMPLE_IDS) {
      const { birthDate, registeredAt } = fakePerson(id);
      const [year, month, day] = birthDate.split("-").map(Number) as [number, number, number];
      expect(Date.parse(registeredAt)).toBeGreaterThanOrEqual(Date.UTC(year + 18, month - 1, day));
    }
  });

  it("範囲外の番号は受け付けない", () => {
    for (const id of [0, -1, 1.5, MAX_FAKE_ID + 1, Number.NaN]) {
      expect(() => fakePerson(id)).toThrow(RangeError);
    }
  });
});
