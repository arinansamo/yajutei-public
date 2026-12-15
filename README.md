# yajutei（野獣邸）

**淫夢語録を返して、攻撃してくるボットの時間を奪うハニーポット。**

インターネットに置いたサーバーには、乗っ取れる機械を探すボットが休みなく来る。
yajutei は、本物らしい顔をした偽物の WordPress・SSH・Telnet を開けておき、来たボットに淫夢語録を返しながら、できるだけ長く引き留める。
来た相手と、相手が試したことはすべて記録し、地球儀の画面で眺められる。

本物の脆弱なソフトは一つも動かしていない。罠はどれも、それらしい応答を返すだけの偽物で、攻撃し返すこともしない。

## 罠

| 罠 | 世界向けの番号 | 何をするか |
| --- | --- | --- |
| 偽 WordPress | 80 | 「24歳、学生です。屋上あります。」という個人ブログのふりをする。下に詳しく |
| SSH の時間稼ぎ | 22・2222 | SSH の名乗りの前に、淫夢語録を 10 秒に 1 行ずつ流し続ける。名乗りまでたどり着かないまま、最長 6 時間引き留める |
| Telnet の時間稼ぎ | 23 | `login:` と `Password:` を出して、試された組み合わせを記録する。そのあとは淫夢語録を 10 秒に 1 行ずつ流し続け、最長 6 時間引き留める |

SSH の決まり（RFC 4253 の 4.2）では、名乗りの前にほかの行を送ってよい。ボットの多くは名乗りが来るまで律儀に待つので、その間ずっと語録を受け取り続ける。

### 偽 WordPress

- ページ: トップ・記事・404（「（そんなページは存在し）ないです」）・readme・`wp-json` などを、WordPress らしい形で返す。中身は淫夢語録
- ログイン: 何を入れても、本物と同じ文言で必ず失敗する。試されたユーザー名とパスワードは記録する（XML-RPC からの試行も同じ）
- パスワードの再設定: 決して通らない画像認証を挟む。答えるたびに問題が先へ進み、だんだんおかしくなる
- 偽の秘密のファイル: ボットがよく漁る `.env`・`.aws/credentials`・`.git-credentials` などに、どこでも使えない偽の鍵を返す
- 偽の git リポジトリ: `.git` を丸ごと落とす道具に、本物の git が読める形の偽のリポジトリを落とさせる
- 偽の管理画面: 偽の鍵のファイルに書いてある合言葉でだけ入れる。どのページも見かけだけで、何も書き換えず、ファイルも受け取らない

ボットが WordPress かどうかを見分けるのに使う応答（ログインの失敗の文言、XML-RPC の応答、状態コード、`X-Powered-By`）は、冗談を入れずに本物と同じにしてある。

## 構成

野獣邸は Oracle Cloud Infrastructure（OCI）の東京リージョン（`ap-tokyo-1`）で運用している。
Ubuntu 24.04 を載せた `VM.Standard.E2.1.Micro`（メモリ 1 GB）1 台で、罠・記録係・来客の地球儀を Docker Compose で動かす。

来客の記録は起動ディスクとは別の 100 GB のブロック・ボリュームに保存し、毎晩 Oracle Object Storage に控えを取る。
サーバーを作り直すときは、[記録の戻し方](server/BACKUP.md)を参照。

```mermaid
flowchart LR
  internet(("インターネット<br/>（ボット）"))
  tailnet(("Tailscale<br/>（持ち主）"))
  maxmind[("MaxMind<br/>GeoLite2")]
  bucket[("オブジェクト<br/>ストレージ")]

  subgraph server["サーバー"]
    edge["edge<br/>nginx"]
    subgraph front["front（外へ出られない網）"]
      traps["traps<br/>偽 WordPress<br/>SSH・Telnet の時間稼ぎ"]
    end
    subgraph back["back（外へ出られない網）"]
      recorder["recorder<br/>記録係"]
    end
    db[("SQLite<br/>attacks.sqlite")]
    geoip[("住所録<br/>GeoLite2")]
    geoipupdate["geoipupdate"]
    viewer["viewer<br/>来客の地球儀"]
    backup["毎晩の控え<br/>（systemd の timer）"]
  end

  internet -- "80・22・2222・23" --> edge
  edge -- "HTTP / PROXY protocol" --> traps
  traps -- "1 件ずつ送る" --> recorder
  recorder --> db
  geoipupdate -- "取り直す" --> maxmind
  geoipupdate --> geoip
  geoip -. "読むだけ" .-> recorder
  tailnet -- "3000" --> viewer
  db -. "読むだけ" .-> viewer
  db --> backup
  backup --> bucket
```

| 箱 | 置き場 | 役目 |
| --- | --- | --- |
| edge | `docker/nginx.conf` | 世界から届く唯一の入口。罠にだけ中継し、攻撃元の住所を見出し（HTTP）か PROXY protocol（SSH・Telnet）で渡す。自分から外へは出ない |
| traps | `apps/traps` | 3 つの罠。受けた来客を 1 件ずつ記録係へ送る。外（インターネット）へは一切出られない |
| recorder | `apps/recorder` | 記録係。来客を SQLite にため、攻撃元の国・都市・回線の持ち主を割り出し、画面の数字の集計表を足していく。どのポートも世界に開かない |
| viewer | `apps/viewer`・`apps/dashboard` | 来客の地球儀。DB を読むだけのページと、新しい来客を流す口（SSE）。Tailscale からしか届かない |
| geoipupdate | `docker/compose.yaml` | 攻撃元の場所の住所録（GeoLite2）を取り直す。外へ出られるのはこの箱だけ |

### 記録があふれないように

攻撃者が送るもので記録係のメモリやディスクを使い切らせないよう、何段かの止め方を入れてある。

- 同じ送り元・同じ時間・同じ中身の繰り返しは、1 行にまとめて回数だけ数える
- 1 日あたり、送り元ごと・回線（IPv6 は /48）ごと・全体で、中身までためる件数に上限がある。超えた分は数だけ数える
- DB が決めた大きさの 9 割に達したら、生の記録はためずに数えるだけにする
- 古い記録は、DB が半分を超えたらオブジェクトストレージの安い層へ移す
- 画面の数字は消さない集計表から出すので、生の記録を移しても数字は減らない

## 守っている決まり

1. 本当に乗っ取られる穴を置かない。本物の脆弱なソフトは動かさず、罠はそれらしい応答を返す偽物にする
2. 攻撃し返さない。相手のサーバーへの侵入・スキャン・妨害をしない
3. 相手に害のあるもの（ZIP 爆弾、マルウェアなど）を送らない。時間を食うだけの無害な応答に限る
4. 偽の個人情報を作らない。罠が持ち帰らせるのは、どこでも使えない偽の鍵や設定に限る
5. 公的機関を名乗らない
6. 攻撃元の IP アドレスを一般に公開しない（来客の地球儀は Tailscale の中だけ）
7. サーバーから外への通信は、必要な宛先だけに絞る
8. 罠が偽物だと分かる手がかり（フレームワーク名の見出しなど）を出さない
9. 秘密の鍵はリポジトリに入れない
10. 攻撃者が送るデータで、記録係のメモリやディスクを使い切らせない

変更のたびに、レビュー役がこの決まりで見る（`.github/claude-review.md`）。

## 手元で動かす

要るもの: Node.js 26 以上、pnpm 11、Docker

```sh
pnpm install
pnpm test        # 各パッケージの試し
pnpm check       # 書式と静的な検査（Biome）
pnpm typecheck   # 型
```

罠・記録係・入口・来客の地球儀を、手元だけで待ち受ける形で立ち上げる。記録の DB は Docker の外のフォルダに置くので、先に作っておく（`RECORDER_DATA_DIR` で場所を変えられる）:

```sh
sudo install -d -o 1000 -g 1000 -m 755 /srv/yajutei/data
docker compose -f docker/compose.yaml up -d --build --wait
bash docker/smoke.sh   # 罠と記録係が決めたとおりにつながっているか確かめる
```

| 開くところ | 住所 |
| --- | --- |
| 偽 WordPress | http://127.0.0.1:8080/ |
| SSH の時間稼ぎ | `ssh -p 2222 127.0.0.1` |
| Telnet の時間稼ぎ | `telnet 127.0.0.1 2323` |
| 来客の地球儀 | http://127.0.0.1:3000/ |

止めるときは `docker compose -f docker/compose.yaml down`（記録は消えない）。

## サーバーに載せる

- 最初の支度（ファイアウォール、本物の SSH を Tailscale の住所だけにする、控えの仕組み）: `server/setup.sh`
- 記録の置き場のディスクを付ける: `server/attach-data-volume.sh`
- コードを送って立ち上げ直す: `server/deploy.sh`（どの番号を世界に開くかは、頭の説明のとおり環境変数で渡す）
- 控えと戻し方: `server/BACKUP.md`

## フォルダ

```text
apps/
  traps/       罠（偽 WordPress・SSH の時間稼ぎ・Telnet の時間稼ぎ）
  recorder/    記録係
  viewer/      来客の地球儀の読む口
  dashboard/   来客の地球儀の画面（Svelte・globe.gl）
packages/
  shared/      記録の形・DB の表の形・集計の決まり
docker/        Dockerfile・compose・nginx の設定
server/        サーバーの支度・デプロイ・控え
.github/       issue と PR の型、試しとレビューの仕組み
```
