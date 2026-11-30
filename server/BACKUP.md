# 記録の DB のバックアップ

記録の DB（`/srv/yajutei/data/attacks.sqlite`）は、毎日 1 回、Oracle の Object Storage のバケットに控えを置く。
サーバーが回収されたり壊れたりしても、控えから新しいサーバーで続きを始められる。

- いつ: 毎日、日本時間の 3 時半ごろ（`yajutei-backup.timer`）。止まっていた日の分は、起きたときに取る
- どこへ: バケット `yajutei-backup`（Always Free の Object Storage は 10 GiB まで）
- どう: 記録係の箱の中で SQLite の `VACUUM INTO` で写しを取り、zstd で圧縮して `attacks-<UTC の時刻>.sqlite.zst` という名前で置く。大きなファイルは分けて送る
  - ディスクの空きが「DB と -wal の大きさ × 2 + 1 GiB」に足りない日は、ディスクを埋めないよう控えを取らずにやめる（journal に「ディスクの空きが足りない」と残る）
- いくつ: 置く前に、新しい控えと合わせて 14 個まで、かつ合計が 8 GiB に収まる分だけ残し、古いものは消す（`/etc/yajutei/backup.env` の `BACKUP_KEEP` と `BACKUP_MAX_BYTES`。上限は Always Free の 10 GiB まで）
  - いまある中でいちばん新しいものは、新しい控えと合わせて 10 GiB に収まるかぎり残す（置くのに失敗しても、控えが 1 つも無くならないように）
  - 新しい控えだけで上限を超えるときは、何も消さず、置かずにやめる
- 鍵: サーバーには置かない。Oracle のインスタンス・プリンシパル（このサーバー自身を身分証にする仕組み）で書き込む

仕組みは `server/setup.sh` が入れる（`/usr/local/sbin/yajutei-backup` と `/opt/yajutei-backup/`）。

## 控えの置き場のメーター

Oracle のコンソールでは、バケットが無料の枠をどれだけ使っているかが分かりにくい（Limits の画面では上限が Unlimited と出る）。
そこで、来客の地球儀（来客名簿の箱のトップ）の「記録の置き場」の満杯メーターの隣に、バケットに置いた量を層ごとに出す。

| 札 | 層 | 中身 | 止める線 | Always Free の枠 |
| --- | --- | --- | --- | --- |
| 控えの置き場（Standard） | Standard | 毎晩の控え（`attacks-*.sqlite.zst`） | 8 GiB（`backup.env` の `BACKUP_MAX_BYTES`） | 10 GiB |
| 古い記録の置き場（Archive） | Archive | 古い記録の引っ越し先（`archive/` の下） | 9 GiB（`archive.env` の `ARCHIVE_MAX_BYTES`） | 10 GiB |

- 大きな数字は止める線に対する割合で、その下に置いた量・止める線・置いた数と、無料の枠に対する割合を出す。止める線の 7 割で黄色、9 割で赤にする
  - Standard が止める線に近いのは、控えが大きくなって、残せる数が 14 個より減っているということ（古いものから消えるので、線は超えない）
  - Archive が止める線に近いのは、もうすぐ引っ越せなくなるということ（記録の DB が満杯に向かう）
- 層は名前ではなく、Oracle が返す層（storageTier）で分ける。料金の枠が層ごとのため。ほかの層（InfrequentAccess など）に置いたものがあれば、断り書きを出す
- 仕組み:
  - 数えるのは、サーバーの上の `/usr/local/sbin/yajutei-bucket-usage`（中身は `/opt/yajutei-backup/bucket_usage.py`。どちらも `server/setup.sh` が入れる）。バケットの一覧を 1 回読み、層ごとの合計と止める線と数えた時刻を `/srv/yajutei/data/bucket-usage.json` に書く
  - 書くときは、同じフォルダの一時ファイルに書いてから名前を付け替える（書き途中を読ませない）
  - 呼ぶのは、毎晩の控え（置くのに失敗したときも。古いものを消したあとかもしれないため）と、引っ越しでアーカイブに置いた回。数えるのに失敗しても、控えや引っ越しは失敗にしない
  - 来客名簿の箱は、いま DB を読むために読み取り専用で借りている `/srv/yajutei/data` から、この JSON を読むだけ（読むだけの口 `/api/summary` と LIVE の口で、基本の数字と一緒に渡す）。箱にはクラウドの身分証も外への通信も持たせない（バケットの権限・ポリシーも変えていない）
- 呼び出しの数: Always Free の Object Storage には、月ごとの API の呼び出しの数にも枠がある。数えるのはもともとバケットに触る回だけなので、増えるのは 1 日に数回。毎時の引っ越しの見回りでは、置かなかった回は数えない
- 画面の出方:
  - JSON がまだ無い: 「まだ数えていません」
  - 読めない・形が違う: 「読めませんでした」
  - 数えてから 1 日半より前: 数字は出したうえで、数えた時刻を黄色にし、毎晩の控えが止まっていないか確かめるよう書き添える
- 手で数え直すとき:
  ```sh
  sudo /usr/local/sbin/yajutei-bucket-usage
  ```

## 最初に Oracle のコンソールで用意するもの

1. **バケット**: Storage → Buckets → Create Bucket
   - 名前は `yajutei-backup`
   - Default Storage Tier は Standard。公開はしない（作った直後は非公開）
2. **動的グループ**（サーバーを身分証として扱う）: Identity & Security → Domains → Default → Dynamic groups → Create
   - 名前は `yajutei-servers`
   - ルールは、このサーバーだけに当てはまるようにする:
     ```
     instance.id = '<サーバーの OCID>'
     ```
   - サーバーを作り直したり引っ越したりしたら、ここの OCID を新しいものに書き換える
3. **ポリシー**（そのグループに、このバケットの中身だけを扱わせる）: Identity & Security → Policies → Create Policy（ルートのコンパートメント）
   - 名前は `yajutei-backup`
   - 文は次の 1 行:
     ```
     Allow dynamic-group 'Default'/'yajutei-servers' to manage objects in tenancy where target.bucket.name = 'yajutei-backup'
     ```

用意できたら、サーバーで 1 回手で流して確かめる:

```sh
sudo systemctl start yajutei-backup.service
sudo journalctl -u yajutei-backup.service -n 20
```

## 控えから戻す

1. Oracle のコンソールのバケット `yajutei-backup` から、戻したい控え（`attacks-….sqlite.zst`）をダウンロードし、サーバーに送る
2. サーバーで、記録係を止めて DB を入れ替える（入れ替える前の DB も念のため残しておく）:
   ```sh
   cd ~/yajutei
   docker compose -f docker/compose.yaml stop traps recorder viewer
   sudo mv /srv/yajutei/data/attacks.sqlite /srv/yajutei/data/attacks.before-restore.sqlite
   sudo rm -f /srv/yajutei/data/attacks.sqlite-wal /srv/yajutei/data/attacks.sqlite-shm
   zstd -d attacks-<時刻>.sqlite.zst -o attacks.sqlite
   sudo install -o 1000 -g 1000 -m 644 attacks.sqlite /srv/yajutei/data/attacks.sqlite
   docker compose -f docker/compose.yaml start recorder traps viewer
   ```
3. 来客の地球儀（来客名簿の箱のトップ）で、件数が戻っていることを確かめる

## 古い記録の自動の引っ越し（満杯を防ぐ）

記録の DB には上限（`DB_MAX_BYTES`。サーバーでは deploy.sh で 25 GiB にする。付け忘れると compose の既定の 10 GiB に戻る。下の「記録の置き場のディスク」）がある。届くと新しい記録を取りこぼすので、届く前に古い生の記録を外へ移す。

- いつ: 1 時間ごと（`yajutei-archive.timer`）。毎日のバックアップとは、同じ鍵（`/run/yajutei-db.lock`）で順番に動く
- 線: 使い具合（空きページを除いた大きさ ÷ 上限）が 5 割を超えたら、古い順に 3 割まで下がる分を移す（`/etc/yajutei/archive.env`）
- どこへ: バケット `yajutei-backup` の `archive/` の下に、Archive Storage の層で置く。Always Free の Archive Storage は 10 GiB（Standard の 10 GiB とは別の枠）で、合計 9 GiB を超えるときは置かずにやめる
- 名前: `archive/attacks-upto-<最後の番号>-<UTC の時刻>.sqlite.zst`。中は attacks の表と、写した範囲の覚え書き（archive_info）
- 確かめ: 置いたものの大きさが手元と合い、DB の該当の件数が写した件数と合うときだけ、DB から消す。どこかで失敗したら消さない
- 覚え書き: 置く前に、置く名前・範囲・件数・大きさを覚え書き（`/var/lib/yajutei/archive-pending`）に書き、消し終えたら消す。次の回の初めに覚え書きがあれば:
  - アーカイブに覚え書きの大きさのとおり置けている: 新しく置かずに、続きを消すだけにする（同じ範囲を重ねて置かない）
  - 置けていない（無い・大きさが違う）: DB の記録が減っていないことを確かめてから、覚え書きを捨てて、もう一度引っ越す。減っていたら、消さずに失敗にする
  - アーカイブを確かめられない（通信のエラーなど）や、覚え書きが壊れている: 何もせずに失敗にする（journal に残る）
- 手で片付けるとき:
  - 覚え書きが壊れている（空・途中まで）: 覚え書きは置く前に書くので、ディスクが満杯などで書けなかったときは、まだ何も置いていない。`sudo rm /var/lib/yajutei/archive-pending` で消してよい（DB からは何も消えていない）
  - 「大きさの合わないものが残っています」と出た: その名前のものは中途半端な置き損ない。新しく置き直した分とは別に、9 GiB の枠を使ったまま残る。90 日たってから、コンソールで消す（それより前に消すと料金がかかる）
- 画面の数字: 消さない集計表から出しているので、変わらない
- アーカイブは消さない。Archive Storage は、置いてから 90 日より前に消すと、残りの日数の分の料金がかかるため

### アーカイブから記録を読む

Archive Storage のものは、そのままでは落とせない。先に戻す（Restore）と、1 時間ほどで落とせるようになる。

1. Oracle のコンソールのバケット `yajutei-backup` で、`archive/` の下の読みたいものを選び、Restore を押す
2. 戻ったら落として `zstd -d` で開く。ふつうの SQLite のファイルなので、そのまま読める（`attacks` の表は記録係と同じ形）

## 記録の置き場のディスク

記録の DB は、サーバーの起動ディスクではなく、別に付けたディスク（Oracle のブロック・ボリューム）の上に置く。
サーバーを作り直したり引っ越したりするときも、ディスクごと付け替えられる。

- ディスク: `yajutei-data`（100 GB、性能は Balanced）。Always Free のディスクの枠は、起動ディスクも合わせて 200 GB まで
- 付け方: Paravirtualized。サーバーの `/etc/fstab` に UUID で書き、`/srv/yajutei/data` に付く
- 付かなかったとき: Docker を起こさない（`/etc/systemd/system/docker.service.d/yajutei-data.conf` の `RequiresMountsFor`）。付かないまま記録係が動くと、起動ディスクの空のフォルダに新しい DB を作ってしまうため。罠も止まるが、SSH（Tailscale）では入れる
- DB の上限: deploy.sh の `DB_MAX_BYTES` で 25 GiB（26843545600）にする。毎日のバックアップは「DB の 2 倍 + 1 GiB」の空きが無いと、その日は取らずにやめる。100 GB のディスクで使えるのは ext4 の予約分を除いて約 88 GiB なので、DB が上限いっぱい（25 GiB）まで育っても、空き 63 GiB ≥ 要る分 51 GiB でバックアップが取れる大きさにした。引っ越しは使い具合 5 割で始まるので、ふだんの DB は 12.5 GiB ほどまでになる
- deploy.sh で `DB_MAX_BYTES` を付け忘れると、既定の 10 GiB に戻る。DB がそれより育っていると、記録係は 9 割を超えたとみなして数えるだけになり、引っ越しも 10 GiB を上限として動く。サーバーでは毎回 `DB_MAX_BYTES=26843545600` を付ける
- バックアップと引っ越しの作業ファイルも、このディスクの上（`/srv/yajutei/data/.backup-work.*`・`.archive-work.*`）に作る。起動ディスクを埋めないように

### 新しく付けるとき

1. Oracle のコンソールの Storage → Block Volumes で、サーバーと同じ可用性ドメインに作る（性能は Balanced、バックアップの決まりは付けない）
2. 作ったディスクの Attached Instances から、サーバーに Paravirtualized で付ける
3. サーバーで、付いた装置名（`lsblk` で、中身の無い 100G のもの）を確かめて流す:
   ```sh
   ssh ubuntu@<サーバー> 'sudo bash -s -- /dev/sdb' < server/attach-data-volume.sh
   ```
   中身の入った装置なら、何もせずに止まる。流す前にバックアップを取り、今の置き場は `/srv/yajutei/data.before-volume` に残す

### 別のサーバーへ付け替えるとき

1. 今のサーバーで罠を止め（`docker compose stop`）、`/etc/fstab` の行を消してから、コンソールでディスクを外す（Detach）
2. 新しいサーバー（同じ可用性ドメイン）に付け、`/etc/fstab` に同じ行を書いて `/srv/yajutei/data` に付ける（中身があるので attach-data-volume.sh は使わない）
3. 動的グループ `yajutei-servers` の OCID を、新しいサーバーのものに書き換える
