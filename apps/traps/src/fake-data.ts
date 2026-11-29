/**
 * 偽の個人情報を、保存せずにその場で作る。
 *
 * レコード番号を種にするので、同じ番号からは毎回同じ人が出る。ファイルを持たずに、
 * 見かけ上は何億件でも名簿を用意できる。
 *
 * 持ち帰られた名簿は攻撃者の手で使われるので、実在の人と一致させないことを最優先にする。
 * - メールアドレスは、例示用に予約されて登録できないドメインだけを使う
 *   （RFC 2606 の example.com・example.net・example.org と、JPRS が予約している example.jp・example0.jp〜example9.jp
 *   のうちのいくつか。.jp の予約は規格ではなく JPRS の現在の規則による。どれも DNS でメールの届け先が無い）
 * - 電話番号は入れない。日本には「絶対に使われない」と決まった番号帯が無いため
 * - 住所は都道府県と市まで。町名と番地は、実在の場所と重ならないことを保証できないので入れない
 * - クレジットカード番号は、末尾のチェック数字（Luhn）をわざと合わない値にする。本物のカード番号は必ず
 *   チェック数字が合うので、本物と一致することはない。決済ではチェック数字の段階で弾かれ、カード会社の
 *   承認までは届かない。ただし攻撃者がチェック数字を直せば、実在の番号帯の中の形の正しい番号になる。
 *   それが偶然本物のカードに当たる危険は残る（攻撃者がでたらめな番号を試すのと同じ程度）
 * - 口座番号・個人番号は入れない
 * 氏名はよくある姓と名の組み合わせで、それだけでは誰かを指さない。よく知られた人と同じ氏名は出さない。
 * 登録した時点で 18 歳以上になるようにする。
 *
 * 一方で、本物の漏洩名簿に見えることも大事にする。フリガナ・性別・生まれ年入りのアドレス・
 * よく使われる弱いパスワードなど、実際の名簿にありがちな癖を入れる。
 */

/** 作れるレコード番号の上限。 */
export const MAX_FAKE_ID = 0xffff_ffff;

/** 例示用に予約されていて、誰も登録できないドメイン。 */
export const RESERVED_EMAIL_DOMAINS = [
  "example.com",
  "example.net",
  "example.org",
  "example.jp",
  "example1.jp",
  "example3.jp",
  "example7.jp",
] as const;

/** 偽の個人情報1件。 */
export type FakePerson = {
  id: number;
  name: string;
  /** フリガナ（全角カタカナ） */
  nameKana: string;
  gender: "男性" | "女性";
  email: string;
  password: string;
  /** カード番号（16 桁）。末尾のチェック数字が合わないので、決済には使えない */
  cardNumber: string;
  /** カードの有効期限（MM/YY） */
  cardExpiry: string;
  /** カードのセキュリティコード（3 桁） */
  cardCvc: string;
  /** 生年月日（YYYY-MM-DD） */
  birthDate: string;
  prefecture: string;
  city: string;
  /** 登録日時（ISO 8601、UTC） */
  registeredAt: string;
  /** 最終ログイン日時（ISO 8601、UTC）。登録日時より後 */
  lastLoginAt: string;
};

/** 姓（漢字・カナ・ローマ字）。多い順に並べ、前ほど出やすくする。 */
const SURNAMES: readonly (readonly [string, string, string])[] = [
  ["佐藤", "サトウ", "sato"],
  ["鈴木", "スズキ", "suzuki"],
  ["高橋", "タカハシ", "takahashi"],
  ["田中", "タナカ", "tanaka"],
  ["伊藤", "イトウ", "ito"],
  ["渡辺", "ワタナベ", "watanabe"],
  ["山本", "ヤマモト", "yamamoto"],
  ["中村", "ナカムラ", "nakamura"],
  ["小林", "コバヤシ", "kobayashi"],
  ["加藤", "カトウ", "kato"],
  ["吉田", "ヨシダ", "yoshida"],
  ["山田", "ヤマダ", "yamada"],
  ["佐々木", "ササキ", "sasaki"],
  ["山口", "ヤマグチ", "yamaguchi"],
  ["松本", "マツモト", "matsumoto"],
  ["井上", "イノウエ", "inoue"],
  ["木村", "キムラ", "kimura"],
  ["林", "ハヤシ", "hayashi"],
  ["斎藤", "サイトウ", "saito"],
  ["清水", "シミズ", "shimizu"],
  ["山崎", "ヤマザキ", "yamazaki"],
  ["森", "モリ", "mori"],
  ["池田", "イケダ", "ikeda"],
  ["橋本", "ハシモト", "hashimoto"],
  ["阿部", "アベ", "abe"],
  ["石川", "イシカワ", "ishikawa"],
  ["山下", "ヤマシタ", "yamashita"],
  ["中島", "ナカジマ", "nakajima"],
  ["石井", "イシイ", "ishii"],
  ["小川", "オガワ", "ogawa"],
  ["前田", "マエダ", "maeda"],
  ["岡田", "オカダ", "okada"],
  ["長谷川", "ハセガワ", "hasegawa"],
  ["藤田", "フジタ", "fujita"],
  ["後藤", "ゴトウ", "goto"],
  ["近藤", "コンドウ", "kondo"],
  ["村上", "ムラカミ", "murakami"],
  ["坂本", "サカモト", "sakamoto"],
  ["遠藤", "エンドウ", "endo"],
  ["青木", "アオキ", "aoki"],
  ["藤井", "フジイ", "fujii"],
  ["西村", "ニシムラ", "nishimura"],
  ["福田", "フクダ", "fukuda"],
  ["太田", "オオタ", "ota"],
  ["三浦", "ミウラ", "miura"],
  ["岡本", "オカモト", "okamoto"],
  ["松田", "マツダ", "matsuda"],
  ["中川", "ナカガワ", "nakagawa"],
  ["中野", "ナカノ", "nakano"],
  ["原田", "ハラダ", "harada"],
  ["小野", "オノ", "ono"],
  ["田村", "タムラ", "tamura"],
  ["竹内", "タケウチ", "takeuchi"],
  ["金子", "カネコ", "kaneko"],
  ["和田", "ワダ", "wada"],
  ["中山", "ナカヤマ", "nakayama"],
  ["石田", "イシダ", "ishida"],
  ["上田", "ウエダ", "ueda"],
  ["森田", "モリタ", "morita"],
  ["原", "ハラ", "hara"],
  ["藤原", "フジワラ", "fujiwara"],
  ["小島", "コジマ", "kojima"],
  ["野口", "ノグチ", "noguchi"],
  ["松井", "マツイ", "matsui"],
  ["千葉", "チバ", "chiba"],
  ["岩崎", "イワサキ", "iwasaki"],
  ["桜井", "サクライ", "sakurai"],
  ["野村", "ノムラ", "nomura"],
  ["木下", "キノシタ", "kinoshita"],
  ["菊地", "キクチ", "kikuchi"],
  ["佐野", "サノ", "sano"],
  ["大野", "オオノ", "ono"],
  ["杉山", "スギヤマ", "sugiyama"],
  ["新井", "アライ", "arai"],
  ["渡部", "ワタナベ", "watanabe"],
  ["浅野", "アサノ", "asano"],
  ["大塚", "オオツカ", "otsuka"],
  ["久保", "クボ", "kubo"],
  ["平野", "ヒラノ", "hirano"],
  ["河野", "コウノ", "kono"],
  ["宮本", "ミヤモト", "miyamoto"],
  ["宮崎", "ミヤザキ", "miyazaki"],
  ["高木", "タカギ", "takagi"],
  ["工藤", "クドウ", "kudo"],
  ["安藤", "アンドウ", "ando"],
  ["島田", "シマダ", "shimada"],
  ["谷口", "タニグチ", "taniguchi"],
  ["内田", "ウチダ", "uchida"],
  ["丸山", "マルヤマ", "maruyama"],
  ["今井", "イマイ", "imai"],
  ["高田", "タカダ", "takada"],
  ["増田", "マスダ", "masuda"],
  ["小山", "コヤマ", "koyama"],
  ["大西", "オオニシ", "onishi"],
  ["水野", "ミズノ", "mizuno"],
  ["桑原", "クワハラ", "kuwahara"],
  ["北村", "キタムラ", "kitamura"],
  ["横山", "ヨコヤマ", "yokoyama"],
  ["酒井", "サカイ", "sakai"],
];

/** 名（漢字・カナ・ローマ字・性別）。 */
const GIVEN_NAMES: readonly (readonly [string, string, string, "男性" | "女性"])[] = [
  ["翔太", "ショウタ", "shota", "男性"],
  ["大輔", "ダイスケ", "daisuke", "男性"],
  ["健太", "ケンタ", "kenta", "男性"],
  ["直樹", "ナオキ", "naoki", "男性"],
  ["誠", "マコト", "makoto", "男性"],
  ["亮", "リョウ", "ryo", "男性"],
  ["陽介", "ヨウスケ", "yosuke", "男性"],
  ["翼", "ツバサ", "tsubasa", "男性"],
  ["蓮", "レン", "ren", "男性"],
  ["悠斗", "ユウト", "yuto", "男性"],
  ["大和", "ヤマト", "yamato", "男性"],
  ["健一", "ケンイチ", "kenichi", "男性"],
  ["和也", "カズヤ", "kazuya", "男性"],
  ["隆", "タカシ", "takashi", "男性"],
  ["剛", "ツヨシ", "tsuyoshi", "男性"],
  ["修", "オサム", "osamu", "男性"],
  ["学", "マナブ", "manabu", "男性"],
  ["美咲", "ミサキ", "misaki", "女性"],
  ["陽菜", "ヒナ", "hina", "女性"],
  ["結衣", "ユイ", "yui", "女性"],
  ["愛", "アイ", "ai", "女性"],
  ["さくら", "サクラ", "sakura", "女性"],
  ["優子", "ユウコ", "yuko", "女性"],
  ["恵", "メグミ", "megumi", "女性"],
  ["由美", "ユミ", "yumi", "女性"],
  ["彩", "アヤ", "aya", "女性"],
  ["真由美", "マユミ", "mayumi", "女性"],
  ["葵", "アオイ", "aoi", "女性"],
  ["七海", "ナナミ", "nanami", "女性"],
  ["千尋", "チヒロ", "chihiro", "女性"],
  ["奈々", "ナナ", "nana", "女性"],
  ["麻衣", "マイ", "mai", "女性"],
  ["明美", "アケミ", "akemi", "女性"],
  ["涼子", "リョウコ", "ryoko", "女性"],
  ["智子", "トモコ", "tomoko", "女性"],
  ["大翔", "ヒロト", "hiroto", "男性"],
  ["陸", "リク", "riku", "男性"],
  ["颯太", "ソウタ", "sota", "男性"],
  ["拓海", "タクミ", "takumi", "男性"],
  ["海斗", "カイト", "kaito", "男性"],
  ["優太", "ユウタ", "yuta", "男性"],
  ["慎也", "シンヤ", "shinya", "男性"],
  ["康介", "コウスケ", "kosuke", "男性"],
  ["智也", "トモヤ", "tomoya", "男性"],
  ["雄一", "ユウイチ", "yuichi", "男性"],
  ["浩", "ヒロシ", "hiroshi", "男性"],
  ["進", "ススム", "susumu", "男性"],
  ["結菜", "ユイナ", "yuina", "女性"],
  ["莉子", "リコ", "riko", "女性"],
  ["美優", "ミユ", "miyu", "女性"],
  ["香織", "カオリ", "kaori", "女性"],
  ["洋子", "ヨウコ", "yoko", "女性"],
  ["京子", "キョウコ", "kyoko", "女性"],
  ["久美子", "クミコ", "kumiko", "女性"],
  ["早紀", "サキ", "saki", "女性"],
  ["瑞穂", "ミズホ", "mizuho", "女性"],
  ["遥", "ハルカ", "haruka", "女性"],
  ["美穂", "ミホ", "miho", "女性"],
  ["悠真", "ユウマ", "yuma", "男性"],
  ["湊", "ミナト", "minato", "男性"],
  ["蒼", "アオイ", "aoi", "男性"],
  ["樹", "イツキ", "itsuki", "男性"],
  ["大輝", "ダイキ", "daiki", "男性"],
  ["翔", "ショウ", "sho", "男性"],
  ["達也", "タツヤ", "tatsuya", "男性"],
  ["直人", "ナオト", "naoto", "男性"],
  ["和樹", "カズキ", "kazuki", "男性"],
  ["健二", "ケンジ", "kenji", "男性"],
  ["正樹", "マサキ", "masaki", "男性"],
  ["洋平", "ヨウヘイ", "yohei", "男性"],
  ["圭", "ケイ", "kei", "男性"],
  ["俊介", "シュンスケ", "shunsuke", "男性"],
  ["秀樹", "ヒデキ", "hideki", "男性"],
  ["勇気", "ユウキ", "yuki", "男性"],
  ["雅人", "マサト", "masato", "男性"],
  ["光", "ヒカル", "hikaru", "男性"],
  ["修平", "シュウヘイ", "shuhei", "男性"],
  ["陽太", "ヨウタ", "yota", "男性"],
  ["陽葵", "ヒマリ", "himari", "女性"],
  ["凛", "リン", "rin", "女性"],
  ["芽依", "メイ", "mei", "女性"],
  ["楓", "カエデ", "kaede", "女性"],
  ["美月", "ミヅキ", "mizuki", "女性"],
  ["真央", "マオ", "mao", "女性"],
  ["綾香", "アヤカ", "ayaka", "女性"],
  ["由香", "ユカ", "yuka", "女性"],
  ["理恵", "リエ", "rie", "女性"],
  ["直美", "ナオミ", "naomi", "女性"],
  ["加奈子", "カナコ", "kanako", "女性"],
  ["沙織", "サオリ", "saori", "女性"],
  ["舞子", "マイコ", "maiko", "女性"],
  ["恵美", "エミ", "emi", "女性"],
  ["千夏", "チナツ", "chinatsu", "女性"],
  ["亜美", "アミ", "ami", "女性"],
  ["未来", "ミク", "miku", "女性"],
  ["菜々子", "ナナコ", "nanako", "女性"],
  ["文香", "フミカ", "fumika", "女性"],
  ["友美", "トモミ", "tomomi", "女性"],
];

/** よく知られた人（実在・架空）と同じ氏名。名簿には出さない。 */
export const FAMOUS_NAMES: ReadonlySet<string> = new Set([
  "高橋 大輔",
  "山本 彩",
  "林 修",
  "清水 翔太",
  "前田 健太",
  "伊藤 誠",
  "小野 大輔",
  "中山 美穂",
  "森田 剛",
  "小林 誠",
  "山口 智子",
  "宮崎 葵",
  "桜井 翔",
  "松井 秀樹",
  "杉山 愛",
  "安藤 優子",
  "今井 翼",
  "大塚 愛",
]);

/** 都道府県と、その県庁所在地（東京都は新宿区）。 */
const PLACES: readonly (readonly [string, string])[] = [
  ["北海道", "札幌市"],
  ["青森県", "青森市"],
  ["岩手県", "盛岡市"],
  ["宮城県", "仙台市"],
  ["秋田県", "秋田市"],
  ["山形県", "山形市"],
  ["福島県", "福島市"],
  ["茨城県", "水戸市"],
  ["栃木県", "宇都宮市"],
  ["群馬県", "前橋市"],
  ["埼玉県", "さいたま市"],
  ["千葉県", "千葉市"],
  ["東京都", "新宿区"],
  ["神奈川県", "横浜市"],
  ["新潟県", "新潟市"],
  ["富山県", "富山市"],
  ["石川県", "金沢市"],
  ["福井県", "福井市"],
  ["山梨県", "甲府市"],
  ["長野県", "長野市"],
  ["岐阜県", "岐阜市"],
  ["静岡県", "静岡市"],
  ["愛知県", "名古屋市"],
  ["三重県", "津市"],
  ["滋賀県", "大津市"],
  ["京都府", "京都市"],
  ["大阪府", "大阪市"],
  ["兵庫県", "神戸市"],
  ["奈良県", "奈良市"],
  ["和歌山県", "和歌山市"],
  ["鳥取県", "鳥取市"],
  ["島根県", "松江市"],
  ["岡山県", "岡山市"],
  ["広島県", "広島市"],
  ["山口県", "山口市"],
  ["徳島県", "徳島市"],
  ["香川県", "高松市"],
  ["愛媛県", "松山市"],
  ["高知県", "高知市"],
  ["福岡県", "福岡市"],
  ["佐賀県", "佐賀市"],
  ["長崎県", "長崎市"],
  ["熊本県", "熊本市"],
  ["大分県", "大分市"],
  ["宮崎県", "宮崎市"],
  ["鹿児島県", "鹿児島市"],
  ["沖縄県", "那覇市"],
];

/**
 * でたらめなパスワードに使う文字。見分けにくい 0・1・l・o・I・O を外してある。
 * 0 と 1 が無いので、パスワードの中に携帯電話の番号のような数字の並び（090…）はできない。
 */
const PASSWORD_CHARS = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const DAY_MS = 86_400_000;
const BIRTH_FROM = Date.UTC(1950, 0, 1);
const BIRTH_TO = Date.UTC(2005, 11, 31);
const REGISTERED_FROM = Date.UTC(2015, 0, 1);
/** 名簿が漏れたことにする日時。最終ログインはこれより前、登録はさらに 30 日以上前にする。 */
const LEAKED_AT = Date.UTC(2026, 10, 1);
const REGISTERED_TO = LEAKED_AT - 30 * DAY_MS;
/** 登録できる年齢。 */
const ADULT_YEARS = 18;

/** カード番号の頭。Visa を半分、Mastercard と JCB を 4 分の 1 ずつにする。 */
const CARD_PREFIXES = [
  "4",
  "4",
  "4",
  "4",
  "4",
  "4",
  "51",
  "53",
  "55",
  "3528",
  "3540",
  "3566",
] as const;

/**
 * Luhn の計算で、末尾に置くべきチェック数字を求める。
 * @param body チェック数字を除いた数字の並び
 * @returns 正しいチェック数字（0〜9）
 */
export function luhnCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let digit = Number(body[body.length - 1 - i]);
    // 右から数えて奇数番目（チェック数字の隣から）を2倍する
    if (i % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return (10 - (sum % 10)) % 10;
}

/** 漏洩名簿に実際によく出てくる、弱いパスワード。 */
const COMMON_PASSWORDS = [
  "123456",
  "12345678",
  "123456789",
  "password",
  "password1",
  "qwerty",
  "111111",
  "abc123",
  "iloveyou",
  "1q2w3e4r",
] as const;

/**
 * 32 ビットの種から、0 以上 1 未満の数を次々に返す関数を作る（mulberry32）。
 * 暗号には使えないが、名簿の見た目を散らすには十分。
 * @param seed 種
 * @returns 呼ぶたびに次の数を返す関数
 */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * 偽の個人情報を1件作る。
 * @param id レコード番号（1 以上 MAX_FAKE_ID 以下の整数）。同じ番号からは毎回同じ人が出る
 * @returns 偽の個人情報
 * @throws 番号が範囲外のとき
 */
export function fakePerson(id: number): FakePerson {
  if (!Number.isInteger(id) || id < 1 || id > MAX_FAKE_ID) {
    throw new RangeError(`レコード番号は 1 以上 ${MAX_FAKE_ID} 以下の整数にしてください: ${id}`);
  }
  // 隣り合う番号でも似た人にならないよう、番号をかき混ぜてから種にする
  const next = random(Math.imul(id ^ (id >>> 16), 0x45d9f3b) ^ 0x9e3779b9);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const between = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));

  // 多い姓ほど出やすくする（前の方に少し寄せる）。よく知られた人と同じ氏名になったら引き直す
  let surnameEntry: (typeof SURNAMES)[number];
  let givenEntry: (typeof GIVEN_NAMES)[number];
  do {
    surnameEntry = SURNAMES[
      Math.floor(next() ** 1.3 * SURNAMES.length)
    ] as (typeof SURNAMES)[number];
    givenEntry = pick(GIVEN_NAMES);
  } while (FAMOUS_NAMES.has(`${surnameEntry[0]} ${givenEntry[0]}`));
  const [surname, surnameKana, surnameRomaji] = surnameEntry;
  const [given, givenKana, givenRomaji, gender] = givenEntry;
  const [prefecture, city] = pick(PLACES);

  const birthDay = between(BIRTH_FROM / DAY_MS, BIRTH_TO / DAY_MS);
  const birthDate = new Date(birthDay * DAY_MS).toISOString().slice(0, 10);
  const birthYear = birthDate.slice(0, 4);

  // アドレスの後ろには、生まれ年（4桁か2桁）・適当な数字・何も付けない、のどれかを付ける
  const roll = next();
  const suffix =
    roll < 0.25
      ? birthYear
      : roll < 0.4
        ? birthYear.slice(2)
        : roll < 0.65
          ? String(between(1, 99))
          : "";
  const separator = pick([".", "_", "", ""]);
  const local =
    next() < 0.8
      ? `${givenRomaji}${separator}${surnameRomaji}`
      : `${surnameRomaji}${separator}${givenRomaji}`;
  const email = `${local}${suffix}@${pick(RESERVED_EMAIL_DOMAINS)}`;

  // 3割ほどは、本物の名簿と同じく弱いパスワードにする
  const kind = next();
  let password: string;
  if (kind < 0.12) {
    password = pick(COMMON_PASSWORDS);
  } else if (kind < 0.3) {
    password = `${givenRomaji}${pick([birthYear, birthDate.slice(5).replace("-", ""), "123"])}`;
  } else {
    password = "";
    const length = between(10, 14);
    for (let i = 0; i < length; i++) password += pick([...PASSWORD_CHARS]);
  }

  // カード番号: 15 桁まで作り、末尾には正しいチェック数字から 1〜9 ずらした数字を置く
  let cardBody = pick(CARD_PREFIXES);
  while (cardBody.length < 15) cardBody += String(between(0, 9));
  const cardNumber = `${cardBody}${(luhnCheckDigit(cardBody) + between(1, 9)) % 10}`;
  const cardExpiry = `${String(between(1, 12)).padStart(2, "0")}/${String(between(27, 31))}`;
  const cardCvc = String(between(0, 999)).padStart(3, "0");

  // 登録は 18 歳になってから。生年月日の 18 年後と、サービスの始まりの遅い方から
  const adultAt = Date.UTC(
    Number(birthYear) + ADULT_YEARS,
    Number(birthDate.slice(5, 7)) - 1,
    Number(birthDate.slice(8, 10)),
  );
  const registered = between(Math.max(REGISTERED_FROM, adultAt) / 1000, REGISTERED_TO / 1000);
  const lastLogin = between(registered, LEAKED_AT / 1000);

  return {
    id,
    name: `${surname} ${given}`,
    nameKana: `${surnameKana} ${givenKana}`,
    gender,
    email,
    password,
    cardNumber,
    cardExpiry,
    cardCvc,
    birthDate,
    prefecture,
    city,
    registeredAt: new Date(registered * 1000).toISOString(),
    lastLoginAt: new Date(lastLogin * 1000).toISOString(),
  };
}
