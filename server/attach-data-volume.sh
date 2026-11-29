#!/usr/bin/env bash
# 記録の置き場を、サーバーに付けた別のディスク（Oracle のブロック・ボリューム）に移す。
# サーバーの中で、root で 1 度だけ流す（手元の PC からなら: ssh ubuntu@<サーバー> 'sudo bash -s -- /dev/sdb' < server/attach-data-volume.sh）
#
#   sudo bash attach-data-volume.sh <ディスクの装置名（例: /dev/sdb）>
#
# 先に Oracle のコンソール（Storage → Block Volumes）でディスクを作り、サーバーに Paravirtualized で付けておく
# （server/BACKUP.md の「記録の置き場のディスク」）。
#
# このスクリプトがすること:
#   1. 装置が「中身の無いディスク」であることを確かめる（何か入っていたら、何もせずに止まる）
#   2. 毎日のバックアップを 1 回取る
#   3. ext4 にして、罠と記録係と来客名簿を止め、今の記録を写す。写した DB が壊れていないことを確かめる
#   4. 今の置き場は /srv/yajutei/data.before-volume に残し（消さない）、新しいディスクを /srv/yajutei/data に付ける
#   5. 起動のときに付くよう /etc/fstab に書き、ディスクが付かなかったときは Docker を起こさないようにする
#      （付かないまま記録係が動くと、起動ディスクの空のフォルダに新しい DB を作ってしまうため）
#   6. 罠と記録係と来客名簿を動かし直す
set -euo pipefail

DEV="${1:?ディスクの装置名を渡してください（例: /dev/sdb）}"
DATA_DIR=/srv/yajutei/data
NEW_MNT=/mnt/yajutei-data-new
COMPOSE="docker compose -f /home/ubuntu/yajutei/docker/compose.yaml"

if [ "$(id -u)" -ne 0 ]; then
  echo "root で流してください" >&2
  exit 1
fi
if [ ! -b "$DEV" ]; then
  echo "${DEV} はディスクではありません" >&2
  exit 1
fi
if [ -n "$(blkid "$DEV" 2>/dev/null)" ] || [ -n "$(lsblk -no NAME "$DEV" | tail -n +2)" ]; then
  echo "${DEV} にはすでに何か入っています（ファイルシステムか区画）。消さないよう、何もせずに止まります" >&2
  exit 1
fi
if mountpoint -q "$DATA_DIR"; then
  echo "${DATA_DIR} はもう別のディスクに付いています。何もせずに止まります" >&2
  exit 1
fi

echo "== 1. バックアップを 1 回取る =="
systemctl start yajutei-backup.service
# ここから置き場を入れ替え終えるまで、毎日のバックアップと引っ越し（yajutei-backup・yajutei-archive）と同じ鍵を持つ。
# 写している最中や、置き場を入れ替えている最中に、それらが動かないように。
# 鍵は、上のバックアップが終わってから取る（先に取ると、バックアップが鍵を待って止まる）
exec 9>/run/yajutei-db.lock
flock -w 7200 9

# 途中で失敗したら、元の置き場に戻してから、止めた箱を動かし直す（罠を止めたままにしない）。
# 置き場を入れ替えている途中（手順 4）で失敗したときは、新しいディスクを外し、空の ${DATA_DIR} を消して、
# ${DATA_DIR}.before-volume を元の場所に戻す。戻せなければ、箱は動かさずに止まる
# （起動ディスクの空のフォルダで記録係を動かすと、別の DB に記録が分かれてしまうため）
STOPPED=0
SWAPPING=0
SWAPPED=0
cleanup() {
  status=$?
  [ "$status" -eq 0 ] && return
  echo "途中で失敗しました" >&2
  if mountpoint -q "$NEW_MNT"; then umount "$NEW_MNT" || true; fi
  if [ "$SWAPPING" = 1 ]; then
    echo "置き場を入れ替えている途中だったので、元の置き場に戻します" >&2
    if mountpoint -q "$DATA_DIR"; then umount "$DATA_DIR" || true; fi
    if [ -d "${DATA_DIR}.before-volume" ] && ! mountpoint -q "$DATA_DIR"; then
      if [ -d "$DATA_DIR" ]; then rmdir "$DATA_DIR" || true; fi
      if [ ! -e "$DATA_DIR" ]; then mv "${DATA_DIR}.before-volume" "$DATA_DIR" || true; fi
    fi
    sed -i "\|^UUID=${UUID:-none} ${DATA_DIR} |d" /etc/fstab
    rm -f /etc/systemd/system/docker.service.d/yajutei-data.conf
    systemctl daemon-reload || true
    if [ -d "${DATA_DIR}.before-volume" ]; then
      echo "元の置き場に戻せませんでした。箱は動かさずに止まります（${DATA_DIR} と ${DATA_DIR}.before-volume を手で見てください）" >&2
      return
    fi
  fi
  if [ "$STOPPED" = 1 ]; then $COMPOSE start recorder traps viewer || true; fi
  if [ "$SWAPPED" = 0 ]; then
    echo "流し直す前に、${DEV} の中身を消してください（sudo wipefs -a ${DEV}）。最初の確かめで止まるため" >&2
  fi
}
trap cleanup EXIT

echo "== 2. ${DEV} を ext4 にする =="
mkfs.ext4 -q -L yajutei-data "$DEV"
UUID="$(blkid -s UUID -o value "$DEV")"
mkdir -p "$NEW_MNT"
mount "$DEV" "$NEW_MNT"

echo "== 3. 罠と記録係と来客名簿を止めて、記録を写す =="
STOPPED=1
$COMPOSE stop traps recorder viewer
# バックアップや引っ越しの作業の跡（.backup-work.* など）は写さない
find "$DATA_DIR" -mindepth 1 -maxdepth 1 ! -name '.backup-work.*' ! -name '.archive-work.*' \
  ! -name '.backup-snapshot.sqlite' ! -name '.archive-*.sqlite' -exec cp -a {} "$NEW_MNT/" \;
chown 1000:1000 "$NEW_MNT"
chmod 755 "$NEW_MNT"
python3 - "$NEW_MNT/attacks.sqlite" <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
result = db.execute("PRAGMA integrity_check").fetchone()[0]
rows = db.execute("SELECT count(*) FROM attacks").fetchone()[0]
print(f"写した DB: 整合性の検査 {result}、記録 {rows} 件")
if result != "ok":
    sys.exit("写した DB が壊れています")
PY
umount "$NEW_MNT"
rmdir "$NEW_MNT"

echo "== 4. 新しいディスクを ${DATA_DIR} に付ける（今の置き場は ${DATA_DIR}.before-volume に残す） =="
SWAPPING=1
mv "$DATA_DIR" "${DATA_DIR}.before-volume"
install -d -o 1000 -g 1000 -m 755 "$DATA_DIR"
if ! grep -q "UUID=${UUID}" /etc/fstab; then
  echo "UUID=${UUID} ${DATA_DIR} ext4 defaults,nofail,x-systemd.device-timeout=60s 0 2" >> /etc/fstab
fi
systemctl daemon-reload
mount "$DATA_DIR"

echo "== 5. ディスクが付かなかったときは、Docker を起こさない =="
mkdir -p /etc/systemd/system/docker.service.d
cat > /etc/systemd/system/docker.service.d/yajutei-data.conf <<UNIT
[Unit]
# 記録の置き場のディスク（server/attach-data-volume.sh が付けたもの）が付いてから動く
RequiresMountsFor=${DATA_DIR}
UNIT
systemctl daemon-reload

# ここまで来たら、置き場の入れ替えは済んだ。このあとで失敗しても、元には戻さない
SWAPPING=0
SWAPPED=1
echo "== 6. 動かし直す =="
$COMPOSE start recorder traps viewer
findmnt "$DATA_DIR"
df -h "$DATA_DIR" | tail -n 1
