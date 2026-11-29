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
3. 来客名簿のページで、件数が戻っていることを確かめる
