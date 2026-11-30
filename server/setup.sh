#!/usr/bin/env bash
# Oracle Cloud の Ubuntu 24.04 のサーバーを、罠を動かせる形に整える。何度流しても同じ形になる。
# サーバーの中で、root で流す:
#   sudo bash setup.sh
# 手元の PC からなら:
#   ssh ubuntu@<サーバー> 'sudo bash -s' < server/setup.sh
#
# サーバーを新しく立てるときの流れ:
#   1. Oracle のコンソールでサーバーを作る。この時点では SSH（22 番）だけが世界に開いている
#   2. 公開 IP の 22 番で入り、このスクリプトを流す（Tailscale も入る）
#   3. サーバーで `sudo tailscale up --hostname=<名前>` を打ち、出た URL を開いて自分の Tailscale の網に入れる
#   4. Tailscale の住所で SSH に入れることを確かめてから、Tailscale の住所でこのスクリプトをもう一度流す。
#      本物の SSH が Tailscale の住所でだけ待ち受けるようになり、以後は Tailscale の中からだけ入れる
#   5. 記録の置き場のディスクを付けるなら、ここで server/attach-data-volume.sh を流す（server/BACKUP.md）
#   6. server/deploy.sh で罠を立ち上げ（22 番も SSH の時間稼ぎに回す）、Oracle のファイアウォール
#      （VCN → Security → Default Security List → Security rules）で 80・22・2222・23 番（TCP）を世界に開く
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "root で流してください（sudo bash setup.sh）" >&2
  exit 1
fi

# ---- スワップ ----
# メモリ 1 GB の小さいサーバーでも、イメージの組み立て（依存を入れる）で詰まらないように、ディスクに 2 GB の仮のメモリを置く。
# 大きいサーバーでも、あって困らない
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
fi
swapon --show=NAME --noheadings | grep -qx /swapfile || swapon /swapfile
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
# メモリが足りなくなるまでは、なるべくスワップを使わない
echo 'vm.swappiness = 10' > /etc/sysctl.d/90-yajutei-swap.conf
sysctl --quiet --system

# ---- 使わないものを止める ----
# rpcbind（111 番）は NFS 用。使わないので止める（外からは Oracle のファイアウォールで届かないが、念のため）
systemctl disable --now rpcbind.service rpcbind.socket 2>/dev/null || true

# ---- Docker ----
# Ubuntu の docker.io ではなく、Docker の公式の配布元から入れる（compose の新しい版が入るように）
if ! command -v docker >/dev/null; then
  apt-get update
  apt-get install -y ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

# コンテナのログは、1 つあたり 10 MB × 3 本までにして、攻撃が多くてもディスクを埋めないようにする。
# 中身が変わったときだけ書き換えて Docker を再起動する（流し直すたびに罠を止めて、記録を取りこぼさないように）
mkdir -p /etc/docker
DAEMON_JSON='{
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}'
if [ "$(cat /etc/docker/daemon.json 2>/dev/null)" != "$DAEMON_JSON" ]; then
  printf '%s\n' "$DAEMON_JSON" > /etc/docker/daemon.json
  systemctl restart docker
fi
systemctl enable --now docker

# ubuntu ユーザーが sudo なしで docker を使えるようにする（次にログインし直したときから効く）。
# docker のグループは実質 root と同じ力を持つ。ただ、Oracle の Ubuntu の ubuntu ユーザーは最初から
# 合言葉なしで sudo できるので、ここで新しく増える力は無い。入り口の SSH は Tailscale の中だけに閉じる
usermod -aG docker ubuntu

# ---- 記録の DB の置き場所 ----
# 記録係の箱の中の node（番号 1000）が書けて、ubuntu などほかのユーザーも読めるフォルダにする。
# Docker の外のふつうのフォルダなので、VS Code の Remote - SSH などでも実物が見える
install -d -m 755 /srv/yajutei
install -d -o 1000 -g 1000 -m 755 /srv/yajutei/data

# ---- 攻撃元の場所の住所録（GeoLite2）と、MaxMind の鍵の置き場所 ----
# 住所録は geoipupdate の箱の中の root が書き、記録係（番号 1000）が読む。特別な権限を外した root でも書けるよう、root の持ち物にする
install -d -m 755 /srv/yajutei/geoip
# MaxMind の鍵は、ubuntu が VS Code などで書き込めて、geoipupdate の箱の中の root がグループ（root）として読める形にする。
# 中身が空のファイルを用意するだけで、鍵そのものは書かない（鍵は自分で 1 行貼る）
install -d -o ubuntu -g root -m 750 /srv/yajutei/secrets
if [ ! -e /srv/yajutei/secrets/maxmind-license-key ]; then
  install -o ubuntu -g root -m 640 /dev/null /srv/yajutei/secrets/maxmind-license-key
fi

# ---- 入口（edge）と来客名簿のページ（viewer）の通信を、ホストのファイアウォールで絞る ----
# docker/compose.yaml の internet ネットワーク（ホスト側の差し口 yajutei-inet）から外へ向かう
# 新しい通信を落とす。世界から edge へ来た通信への返事は「新しい通信」ではないので通る。
# 罠が乗っ取られて edge から外を叩こうとしても、ここで止まる。
# 来客名簿のページ（差し口 yajutei-admin）も同じく外へは出さず、Tailscale（tailscale0）から来た通信だけを通す。
# 住所録を取り直す geoipupdate（差し口 yajutei-upd）は外へ出る必要があるが、HTTPS（TCP の 443 番）だけにする。
# 名前の引き当ては Docker が箱の外で代わりにするので、53 番を開けなくても困らない。
# 宛先（MaxMind）までは絞らない。MaxMind の IP は決まっておらず、IP で絞ると取り直せなくなるため。
# この箱が持っているのは MaxMind の鍵だけで、読み取り専用・特別な権限なしで動くので、443 番までで良しとする。
# Docker が自分で作る規則の前に入る DOCKER-USER の鎖に足し、起動のたびに Docker のあとで入れ直す
cat > /usr/local/sbin/yajutei-egress-firewall <<'SH'
#!/bin/sh
# yajutei のコンテナの通信を、ホストのファイアウォールで絞る（server/setup.sh が置いたもの）
#   - 入口（edge、差し口 yajutei-inet）と来客名簿のページ（viewer、差し口 yajutei-admin）から外へ向かう、新しい通信を落とす
#   - 来客名簿のページへは、Tailscale（tailscale0）から来た新しい通信だけを通す
#   - 住所録を取り直す geoipupdate（差し口 yajutei-upd）から外へは、HTTPS（TCP の 443 番）だけを通す
set -eu
iptables -N DOCKER-USER 2>/dev/null || true
add() {
  iptables -C DOCKER-USER "$@" 2>/dev/null || iptables -I DOCKER-USER "$@"
}
add -i yajutei-inet ! -o yajutei-inet -m conntrack --ctstate NEW -j DROP
add -i yajutei-admin ! -o yajutei-admin -m conntrack --ctstate NEW -j DROP
add -o yajutei-admin ! -i tailscale0 -m conntrack --ctstate NEW -j DROP
add -i yajutei-upd ! -o yajutei-upd ! -p tcp -m conntrack --ctstate NEW -j DROP
add -i yajutei-upd ! -o yajutei-upd -p tcp ! --dport 443 -m conntrack --ctstate NEW -j DROP
SH
chmod 755 /usr/local/sbin/yajutei-egress-firewall
cat > /etc/systemd/system/yajutei-egress-firewall.service <<'UNIT'
[Unit]
Description=yajutei: restrict container traffic (edge/viewer egress, viewer via Tailscale only, geoipupdate HTTPS only)
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/yajutei-egress-firewall

[Install]
WantedBy=multi-user.target docker.service
UNIT
systemctl daemon-reload
systemctl enable yajutei-egress-firewall.service
systemctl restart yajutei-egress-firewall.service

# ---- 記録の DB の毎日のバックアップ（Oracle の Object Storage） ----
# サーバーが回収されたり壊れたりしても記録を失わないよう、毎日 1 回、DB の控えを Object Storage のバケットに置く。
# サーバーには鍵を置かない。Oracle のインスタンス・プリンシパル（このサーバー自身を身分証にする仕組み）で書き込む。
# そのため Oracle のコンソールで、先に次を用意しておく（server/BACKUP.md）:
#   - バケット yajutei-backup（公開しない）
#   - このサーバーだけを含む動的グループと、そのグループがこのバケットの中身だけを扱えるポリシー
# 書き込みは、Oracle の公式の Python SDK（oci）を、このための仮想環境に入れて使う
apt-get install -y python3-venv zstd >/dev/null
if [ ! -x /opt/yajutei-backup/venv/bin/python ]; then
  python3 -m venv /opt/yajutei-backup/venv
fi
# この仮想環境は Oracle のバケットへ書き込める身分で動くので、依存まで含めて版を固定し、流すたびに勝手に変わらないようにする。
# ハッシュでは固定しない。CPU の種類（AMD と Arm）で落ちてくるファイルが違い、引っ越すとハッシュが合わなくなるため。
# 版を上げるときは、新しい版を入れた仮想環境の pip freeze の結果で、ここを書き換えて流し直す
cat > /opt/yajutei-backup/requirements.txt <<'REQ'
aiohappyeyeballs==2.7.1
aiohttp==3.14.5
aiosignal==1.4.0
asn1crypto==1.5.1
attrs==26.1.0
certifi==2026.11.20
cffi==2.1.1
circuitbreaker==2.1.3
crc32c==2.8
cryptography==50.0.2
frozenlist==1.8.0
idna==3.20
multidict==7.2.1
oci==2.193.0
propcache==0.5.4
pycparser==3.12
PyJWT==2.15.1
pyOpenSSL==26.4.0
python-dateutil==2.9.0.post0
python-pkcs11==0.9.4
pytz==2026.6
six==1.17.0
typing_extensions==4.16.0
urllib3==2.8.0
yarl==1.25.1
REQ
/opt/yajutei-backup/venv/bin/pip install --quiet --no-deps -r /opt/yajutei-backup/requirements.txt
install -d -m 755 /etc/yajutei
if [ ! -e /etc/yajutei/backup.env ]; then
  cat > /etc/yajutei/backup.env <<'ENV'
# 控えを置くバケットと、残す数（新しいものから）
BACKUP_BUCKET=yajutei-backup
BACKUP_KEEP=14
# 控えの大きさの合計の上限（バイト）。Always Free の Object Storage は 10 GiB までなので、余裕を見て 8 GiB。
# 置く前に、新しい控えと合わせてこれに収まるよう古いものから消す（いまある中でいちばん新しいものは、10 GiB に収まるかぎり残す）
BACKUP_MAX_BYTES=8589934592
ENV
fi
# バケットに置いた量を層ごとに数え、来客名簿が読む小さな JSON に書く（server/BACKUP.md の「控えの置き場のメーター」）。
# 来客名簿の箱には身分証も外への通信も持たせないので、数えるのはバケットに触る仕組み（毎晩の控えと引っ越し）の側にする
cat > /opt/yajutei-backup/bucket_usage.py <<'PY'
"""Object Storage のバケットに置いた量を層ごとに数え、JSON に書く（server/setup.sh が置いたもの）。

使い方: bucket_usage.py <書く先の JSON>
バケットは BACKUP_BUCKET、層ごとの止める線は BACKUP_MAX_BYTES（Standard）と ARCHIVE_MAX_BYTES（Archive）。
このサーバー自身を身分証にして、バケットの一覧を 1 回読むだけ（書き込み・消す操作はしない）。
書き途中を読ませないよう、同じフォルダの一時ファイルに書いてから名前を付け替える。
"""
import json
import os
import sys
import tempfile
from datetime import datetime, timezone

import oci

# Always Free の Object Storage の枠。Standard と Archive で別々に 10 GiB ずつ
FREE_BYTES = 10 * 1024**3


def limit(name: str, default: int) -> int:
    value = int(os.environ.get(name, str(default)))
    # 来客名簿は、止める線が 0 以下の JSON を壊れているとみなして全部捨てるので、書く前に止めて原因を出す
    if value < 1:
        sys.exit(f"{name} が 1 より小さいので数えません（いま {value}。/etc/yajutei の決まりを確かめてください）")
    return min(value, FREE_BYTES)


def main() -> None:
    out = sys.argv[1]
    bucket = os.environ["BACKUP_BUCKET"]
    # 止める線は、Oracle に問い合わせる前に確かめる
    standard_limit = limit("BACKUP_MAX_BYTES", 8 * 1024**3)
    archive_limit = limit("ARCHIVE_MAX_BYTES", 9 * 1024**3)
    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    client = oci.object_storage.ObjectStorageClient(config={"region": signer.region}, signer=signer)
    namespace = client.get_namespace().data
    objects = oci.pagination.list_call_get_all_results(
        client.list_objects, namespace, bucket, fields="name,size,storageTier"
    ).data.objects

    # 料金の枠は層ごとなので、名前ではなく層で分ける。知らない層（InfrequentAccess など）は other に入れる
    tiers = {"Standard": [0, 0], "Archive": [0, 0]}
    other = [0, 0]
    for obj in objects:
        total = tiers.get(obj.storage_tier, other)
        total[0] += obj.size or 0
        total[1] += 1

    def tier(key: str, limit_bytes: int) -> dict:
        return {"bytes": tiers[key][0], "objects": tiers[key][1], "limitBytes": limit_bytes, "freeBytes": FREE_BYTES}

    data = {
        "version": 1,
        "countedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "bucket": bucket,
        "standard": tier("Standard", standard_limit),
        "archive": tier("Archive", archive_limit),
        "other": {"bytes": other[0], "objects": other[1]},
    }
    fd, tmp = tempfile.mkstemp(prefix=".bucket-usage.", suffix=".tmp", dir=os.path.dirname(os.path.abspath(out)))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(data, file)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        # 来客名簿の箱（番号 1000）が読めるように
        os.chmod(tmp, 0o644)
        os.replace(tmp, out)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    print(
        f"バケットに置いた量: Standard {tiers['Standard'][0]} バイト（{tiers['Standard'][1]} 個）、"
        f"Archive {tiers['Archive'][0]} バイト（{tiers['Archive'][1]} 個）"
    )


if __name__ == "__main__":
    main()
PY
cat > /usr/local/sbin/yajutei-bucket-usage <<'SH'
#!/bin/sh
# バケットに置いた量を層ごとに数え、来客名簿が読む JSON（記録の置き場の bucket-usage.json）に書く（server/setup.sh が置いたもの）。
# 毎晩の控え（yajutei-backup）と、引っ越しでアーカイブに置いた回（yajutei-archive）の終わりに呼ばれる。手で流してもよい
set -eu
. /etc/yajutei/backup.env
# 引っ越しの決まりが無ければ（setup.sh の途中など）、bucket_usage.py の既定の 9 GiB を使う
ARCHIVE_ENV="${ARCHIVE_ENV_FILE:-/etc/yajutei/archive.env}"
if [ -r "$ARCHIVE_ENV" ]; then . "$ARCHIVE_ENV"; fi
export BACKUP_BUCKET BACKUP_MAX_BYTES
if [ -n "${ARCHIVE_MAX_BYTES:-}" ]; then export ARCHIVE_MAX_BYTES; fi
exec /opt/yajutei-backup/venv/bin/python /opt/yajutei-backup/bucket_usage.py \
  "${BUCKET_USAGE_FILE:-/srv/yajutei/data/bucket-usage.json}"
SH
chmod 755 /usr/local/sbin/yajutei-bucket-usage
cat > /opt/yajutei-backup/upload.py <<'PY'
"""記録の DB の控え（圧縮したファイル）を Object Storage に置き、古いものを消す（server/setup.sh が置いたもの）。

使い方: upload.py <控えのファイル>
バケット・残す数・大きさの合計の上限は、環境変数 BACKUP_BUCKET・BACKUP_KEEP・BACKUP_MAX_BYTES。
このサーバー自身を身分証にして書き込む（鍵は使わない）。
"""
import os
import sys

import oci

PREFIX = "attacks-"
# Always Free の Object Storage の枠。これを超えるとお金がかかる側になるので、一瞬でも超えないようにする
FREE_BYTES = 10 * 1024**3


def main() -> None:
    path = sys.argv[1]
    bucket = os.environ["BACKUP_BUCKET"]
    keep = max(1, int(os.environ.get("BACKUP_KEEP", "14")))
    max_bytes = min(int(os.environ.get("BACKUP_MAX_BYTES", str(8 * 1024**3))), FREE_BYTES)
    new_size = os.path.getsize(path)
    if new_size > max_bytes:
        sys.exit(f"控えが大きすぎて置けません: {new_size / 1024**3:.1f} GiB（上限 {max_bytes / 1024**3:.0f} GiB）")
    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    client = oci.object_storage.ObjectStorageClient(config={"region": signer.region}, signer=signer)
    namespace = client.get_namespace().data

    # 置く前に、新しい控えの分の場所を空けておく（置いた直後に枠を超えないように）。
    # 控えの名前は時刻で始まるので、名前の並びがそのまま古い順になる。新しいものから、
    # 新しい控えと合わせて keep 個まで、かつ合計が max_bytes に収まる分だけ残し、ほかは消す。
    # 置くのに失敗しても控えが 1 つも無くならないよう、いまある中でいちばん新しいものは、枠に収まるかぎり残す
    objects = oci.pagination.list_call_get_all_results(
        client.list_objects, namespace, bucket, prefix=PREFIX, fields="name,size"
    ).data.objects
    kept = 1
    kept_bytes = new_size
    for index, obj in enumerate(sorted(objects, key=lambda o: o.name, reverse=True)):
        size = obj.size or 0
        newest_fits = index == 0 and kept_bytes + size <= FREE_BYTES
        if newest_fits or (kept < keep and kept_bytes + size <= max_bytes):
            kept += 1
            kept_bytes += size
            continue
        client.delete_object(namespace, bucket, obj.name)
        print(f"古い控えを消しました: {bucket}/{obj.name}")

    # 大きなファイルは分けて送る（途中で切れても、その分けた単位からやり直せる）
    name = os.path.basename(path)
    oci.object_storage.UploadManager(client).upload_file(namespace, bucket, name, path)
    print(f"置きました: {bucket}/{name}")
    print(f"残した控え: {kept} 個、合計 {kept_bytes / 1024**2:.1f} MiB（上限 {max_bytes / 1024**3:.0f} GiB）")


if __name__ == "__main__":
    main()
PY
cat > /usr/local/sbin/yajutei-backup <<'SH'
#!/bin/sh
# 記録の DB の控えを取り、Object Storage に置く（server/setup.sh が置いたもの）
#   1. 記録係の箱の中で、SQLite の VACUUM INTO で書き込み中でも崩れない写しを取る
#   2. zstd で圧縮し、時刻の入った名前にする
#   3. Object Storage の古いものを消して場所を空けてから、新しい控えを置く
# 写し（DB と同じ大きさ）と圧縮したもの（たいていは小さいが、最悪で同じ大きさ）が、いっとき同じディスクに増える。
# ディスクを埋めて Ubuntu ごと止めないよう、空きが足りなければ、その日は控えを取らずにやめる
set -eu
. /etc/yajutei/backup.env
export BACKUP_BUCKET BACKUP_KEEP BACKUP_MAX_BYTES
# 古い記録の引っ越し（yajutei-archive）と同時に動かないよう、同じ鍵（ロック）を順番に取る
exec 9>/run/yajutei-db.lock
flock -w 7200 9
DATA_DIR=/srv/yajutei/data
SNAPSHOT=.backup-snapshot.sqlite
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
rm -f "$DATA_DIR/$SNAPSHOT"
DB_BYTES="$(du -cb "$DATA_DIR/attacks.sqlite" "$DATA_DIR/attacks.sqlite-wal" 2>/dev/null | tail -n 1 | cut -f1)"
NEED_BYTES=$((DB_BYTES * 2 + 1024 * 1024 * 1024))
FREE_BYTES="$(df -B1 --output=avail "$DATA_DIR" | tail -n 1 | tr -d ' ')"
if [ "$FREE_BYTES" -lt "$NEED_BYTES" ]; then
  echo "ディスクの空きが足りないので、控えを取りません（空き $((FREE_BYTES / 1048576)) MiB、要る分 $((NEED_BYTES / 1048576)) MiB）" >&2
  exit 1
fi
# 圧縮したものは、写しと同じディスク（空きを確かめた側。記録の置き場のディスクがあれば、その上）に置く
WORK="$(mktemp -d "$DATA_DIR/.backup-work.XXXXXX")"
trap 'rm -rf "$WORK" "$DATA_DIR/$SNAPSHOT"' EXIT
docker exec yajutei-recorder-1 node -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.env.DB_PATH);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("VACUUM INTO \x27/data/'"$SNAPSHOT"'\x27");
  db.close();
'
zstd -q -19 "$DATA_DIR/$SNAPSHOT" -o "$WORK/attacks-$STAMP.sqlite.zst"
echo "控えを取りました: $(du -h "$DATA_DIR/$SNAPSHOT" | cut -f1) → 圧縮して $(du -h "$WORK/attacks-$STAMP.sqlite.zst" | cut -f1)"
# 置くのに失敗しても、古いものを消したあとかもしれないので、バケットに置いた量は数え直す（来客名簿のメーター）。
# 数えるのに失敗しても控えは失敗にしない。置くのに失敗したときは、その失敗で終わる
set +e
/opt/yajutei-backup/venv/bin/python /opt/yajutei-backup/upload.py "$WORK/attacks-$STAMP.sqlite.zst"
STATUS=$?
set -e
/usr/local/sbin/yajutei-bucket-usage || echo "バケットに置いた量を数えられませんでした（来客名簿のメーターは前の値のまま）" >&2
exit "$STATUS"
SH
chmod 755 /usr/local/sbin/yajutei-backup
cat > /etc/systemd/system/yajutei-backup.service <<'UNIT'
[Unit]
Description=yajutei: back up the attack records DB to Object Storage
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/yajutei-backup
UNIT
# 毎日、日本時間の 3 時半ごろ（UTC の 18:30）。止まっていた日の分は、起きたときに取る
cat > /etc/systemd/system/yajutei-backup.timer <<'UNIT'
[Unit]
Description=yajutei: daily backup of the attack records DB

[Timer]
OnCalendar=*-*-* 18:30:00 UTC
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now yajutei-backup.timer

# ---- 古い記録の引っ越し（満杯を防ぐ） ----
# 記録の DB の使い具合（空きページを除いた大きさ ÷ 上限）を 1 時間ごとに見て、線を超えていたら、
# 古い生の記録を Object Storage のアーカイブ（Archive Storage の層。Always Free で 10 GiB。バックアップの枠とは別）へ移し、DB から消す。
# 画面の数字は消さない集計表から出しているので、変わらない。生の記録も、アーカイブに全部残る（server/BACKUP.md）。
# 置き場は、バックアップと同じバケット yajutei-backup の archive/ の下。バックアップの片付けは attacks- で始まる名前だけを見るので、アーカイブは消さない
if [ ! -e /etc/yajutei/archive.env ]; then
  cat > /etc/yajutei/archive.env <<'ENV'
# 使い具合がこの割合を超えたら引っ越しを始め、この割合まで下げる
ARCHIVE_START_RATIO=0.5
ARCHIVE_TARGET_RATIO=0.3
# アーカイブを置く場所と層
ARCHIVE_PREFIX=archive/
ARCHIVE_TIER=Archive
# アーカイブの大きさの合計の上限（バイト）。Always Free の Archive Storage は 10 GiB までなので、余裕を見て 9 GiB。
# 超えるときは置かずにやめる（アーカイブは消さない。Archive Storage は早く消すと最低保管期間の分の料金が要るため）
ARCHIVE_MAX_BYTES=9663676416
ENV
fi
# 引っ越しの覚え書き（消し待ち）の置き場
install -d -m 755 /var/lib/yajutei
cat > /opt/yajutei-backup/archive_upload.py <<'PY'
"""古い記録の引っ越しのファイル（圧縮したもの）を、Object Storage のアーカイブに置く（server/setup.sh が置いたもの）。

使い方: archive_upload.py <ファイル>
        archive_upload.py --exists <置いた名前> <大きさ>   その大きさで置き場にあれば 0、無ければ 3、大きさが違えば 4 で終わる（ほかの失敗は 1）
バケットは BACKUP_BUCKET、置き場と層と大きさの上限は ARCHIVE_PREFIX・ARCHIVE_TIER・ARCHIVE_MAX_BYTES。
置いたあと、置いたものの大きさが手元と合うことを確かめる。合わなければ失敗にする（呼んだ側は DB から消さない）。
"""
import os
import sys

import oci

# Always Free の Archive Storage の枠
FREE_BYTES = 10 * 1024**3


def main() -> None:
    bucket = os.environ["BACKUP_BUCKET"]
    prefix = os.environ.get("ARCHIVE_PREFIX", "archive/")
    tier = os.environ.get("ARCHIVE_TIER", "Archive")
    max_bytes = min(int(os.environ.get("ARCHIVE_MAX_BYTES", str(9 * 1024**3))), FREE_BYTES)
    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    client = oci.object_storage.ObjectStorageClient(config={"region": signer.region}, signer=signer)
    namespace = client.get_namespace().data

    if sys.argv[1] == "--exists":
        name = sys.argv[2]
        expected = int(sys.argv[3])
        try:
            head = client.head_object(namespace, bucket, name)
        except oci.exceptions.ServiceError as error:
            if error.status == 404:
                print(f"アーカイブに見当たりません: {bucket}/{name}")
                sys.exit(3)
            raise
        size = int(head.headers["content-length"])
        if size != expected:
            print(f"アーカイブにありますが、大きさ（{size}）が覚え書き（{expected}）と合いません: {bucket}/{name}")
            sys.exit(4)
        print(f"アーカイブにあります: {bucket}/{name}")
        return

    path = sys.argv[1]

    objects = oci.pagination.list_call_get_all_results(
        client.list_objects, namespace, bucket, prefix=prefix, fields="name,size"
    ).data.objects
    used = sum(o.size or 0 for o in objects)
    size = os.path.getsize(path)
    if used + size > max_bytes:
        sys.exit(
            f"アーカイブの枠が足りないので置きません（いま {used / 1024**2:.1f} MiB、"
            f"新しく {size / 1024**2:.1f} MiB、上限 {max_bytes / 1024**3:.0f} GiB）"
        )
    name = prefix + os.path.basename(path)
    oci.object_storage.UploadManager(client).upload_file(namespace, bucket, name, path, storage_tier=tier)
    placed = int(client.head_object(namespace, bucket, name).headers["content-length"])
    if placed != size:
        sys.exit(f"置いたものの大きさ（{placed}）が、手元（{size}）と合いません: {bucket}/{name}")
    print(f"アーカイブに置きました: {bucket}/{name}（{tier}、{size / 1024**2:.1f} MiB。アーカイブの合計 {(used + size) / 1024**2:.1f} MiB）")


if __name__ == "__main__":
    main()
PY
cat > /usr/local/sbin/yajutei-archive <<'SH'
#!/bin/sh
# 記録の DB の使い具合を見て、線を超えていたら古い記録を Object Storage のアーカイブへ引っ越す（server/setup.sh が置いたもの）
#   1. 記録係の箱の中で使い具合を測り、どこまで引っ越すかを決める（線より下なら何もしない）
#   2. 引っ越す記録を別の SQLite のファイルへ写し、zstd で圧縮する
#   3. アーカイブに置き、置いたものの大きさが合うことを確かめる
#   4. 写した件数と合うことを確かめてから、DB から消す（どこかで失敗したら消さない）
# 置いたあとで消すのに失敗すると、次の回に同じ範囲をもう一度置いて、アーカイブに重なって増えてしまう。
# そうならないよう、置けたら「消し待ち」の覚え書き（状態ファイル）を残し、消し終えたら消す。
# 次の回の初めに覚え書きがあれば、新しく置かずに、アーカイブにあることを確かめてから続きを消すだけにする。
# アーカイブに見当たらなければ、消さずに失敗にする（journal で気づけるように）
# 試すときは ARCHIVE_DB_PATH（箱の中の DB の場所）で写しの DB に、ARCHIVE_ENV_FILE で別の決まりのファイルに、
# ARCHIVE_STATE_FILE で別の覚え書きに向けられる
set -eu
. /etc/yajutei/backup.env
. "${ARCHIVE_ENV_FILE:-/etc/yajutei/archive.env}"
export BACKUP_BUCKET ARCHIVE_PREFIX ARCHIVE_TIER ARCHIVE_MAX_BYTES
# 毎日のバックアップと同時に動かないよう、同じ鍵（ロック）を順番に取る
exec 9>/run/yajutei-db.lock
flock -w 7200 9
DATA_DIR=/srv/yajutei/data
DB_ENV=""
if [ -n "${ARCHIVE_DB_PATH:-}" ]; then DB_ENV="-e DB_PATH=$ARCHIVE_DB_PATH"; fi
run() {
  # shellcheck disable=SC2086
  docker exec -e ARCHIVE_START_RATIO="$ARCHIVE_START_RATIO" -e ARCHIVE_TARGET_RATIO="$ARCHIVE_TARGET_RATIO" \
    $DB_ENV yajutei-recorder-1 node src/archive-cli.ts "$@"
}
field() { printf '%s' "$1" | python3 -c "import json, sys; print(json.load(sys.stdin)['$2'])"; }
upload() { /opt/yajutei-backup/venv/bin/python /opt/yajutei-backup/archive_upload.py "$@"; }
STATE="${ARCHIVE_STATE_FILE:-/var/lib/yajutei/archive-pending}"
# 覚え書きの置き場は setup.sh が作る。ここでは無いときだけ作り、すでにある場所の権限は変えない（/tmp などを指しても壊さないように）
mkdir -p "$(dirname "$STATE")"

# 前の回の覚え書きがあれば、まずその始末をする。覚え書きは「置く前」に書き、消し終えたら消す。
#   - アーカイブに、覚え書きの大きさのとおり置けている: 続きを消すだけで終わる（同じ範囲を重ねて置かない）
#   - 置けていない（無い・大きさが違う）: 消すのは置けたあとだけなので、DB からはまだ何も消えていないはず。
#     それを確かめてから覚え書きを捨て、ふつうの引っ越しに進む（もう一度置く）。減っていたら、消さずに失敗にする
#   - アーカイブを確かめられなかった（通信のエラーなど）: 何もせずに失敗にする（次の回にやり直す）
if [ -e "$STATE" ]; then
  PENDING_NAME="" PENDING_CUTOFF="" PENDING_ROWS="" PENDING_SIZE=""
  read -r PENDING_NAME PENDING_CUTOFF PENDING_ROWS PENDING_SIZE < "$STATE" || true
  for value in "$PENDING_CUTOFF" "$PENDING_ROWS" "$PENDING_SIZE"; do
    case "$value" in
      '' | *[!0-9]*)
        echo "覚え書きが壊れています: $STATE（中身: $(cat "$STATE")）" >&2
        exit 1
        ;;
    esac
  done
  echo "前の回の覚え書きがあります: ${PENDING_NAME}（番号 ${PENDING_CUTOFF} まで、${PENDING_ROWS} 件）"
  set +e
  upload --exists "$PENDING_NAME" "$PENDING_SIZE"
  EXISTS=$?
  set -e
  case "$EXISTS" in
    0)
      DELETED="$(run delete "$PENDING_CUTOFF" "$PENDING_ROWS" resume)"
      rm -f "$STATE"
      echo "続きを消しました: $(field "$DELETED" deleted) 件"
      exit 0
      ;;
    3 | 4)
      LEFT="$(field "$(run count "$PENDING_CUTOFF")" rows)"
      if [ "$LEFT" != "$PENDING_ROWS" ]; then
        echo "アーカイブに置けていないのに、DB の記録が減っています（${PENDING_ROWS} 件 → ${LEFT} 件）。消さずに止めます" >&2
        exit 1
      fi
      rm -f "$STATE"
      if [ "$EXISTS" = 4 ]; then
        echo "大きさの合わないものがアーカイブに残っています（手で片付けてください。server/BACKUP.md）: ${PENDING_NAME}" >&2
      fi
      echo "前の回は置けていなかったので、覚え書きを捨てて、もう一度引っ越します"
      ;;
    *)
      echo "アーカイブを確かめられなかったので、何もしません（次の回にやり直します）" >&2
      exit 1
      ;;
  esac
fi

PLAN="$(run plan)"
PERCENT="$(printf '%s' "$PLAN" | python3 -c "import json, sys; print(f\"{json.load(sys.stdin)['ratio'] * 100:.1f}\")")"
if [ "$(field "$PLAN" action)" = none ]; then
  echo "使い具合 ${PERCENT}%: 引っ越しは要りません"
  exit 0
fi
CUTOFF="$(field "$PLAN" cutoffId)"
ROWS="$(field "$PLAN" rows)"
echo "使い具合 ${PERCENT}%: 番号 ${CUTOFF} までの ${ROWS} 件を引っ越します"

# 写しと圧縮したものが、いっとき同じディスクに増える。空きが足りなければやめる（ディスクを埋めない）
NEED_BYTES="$(printf '%s' "$PLAN" | python3 -c "import json, sys; print(int(json.load(sys.stdin)['bytesToFree'] * 2) + 1024**3)")"
FREE_BYTES="$(df -B1 --output=avail "$DATA_DIR" | tail -n 1 | tr -d ' ')"
if [ "$FREE_BYTES" -lt "$NEED_BYTES" ]; then
  echo "ディスクの空きが足りないので、引っ越しません（空き $((FREE_BYTES / 1048576)) MiB、要る分 $((NEED_BYTES / 1048576)) MiB）" >&2
  exit 1
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_FILE=".archive-$STAMP.sqlite"
# 圧縮したものは、写しと同じディスク（空きを確かめた側）に置く
WORK="$(mktemp -d "$DATA_DIR/.archive-work.XXXXXX")"
trap 'rm -rf "$WORK" "$DATA_DIR/$ARCHIVE_FILE"' EXIT
EXPORTED="$(run export "$CUTOFF" "/data/$ARCHIVE_FILE")"
EXPORTED_ROWS="$(field "$EXPORTED" rows)"
NAME="attacks-upto-$CUTOFF-$STAMP.sqlite.zst"
zstd -q -19 "$DATA_DIR/$ARCHIVE_FILE" -o "$WORK/$NAME"
# 覚え書きは置く前に書く（置いたあと、書く前に落ちても、次の回に重ねて置かないように）
printf '%s %s %s %s\n' "${ARCHIVE_PREFIX}${NAME}" "$CUTOFF" "$EXPORTED_ROWS" "$(stat -c %s "$WORK/$NAME")" > "$STATE"
# 置いたあと（大きさが合わず失敗にしたときも、置いたものは残る）は、バケットに置いた量を数え直す（来客名簿のメーター）。
# 数えるのに失敗しても引っ越しは止めない。置くのに失敗したときは、その失敗で終わる（DB からは消さない）
set +e
upload "$WORK/$NAME"
STATUS=$?
set -e
/usr/local/sbin/yajutei-bucket-usage || echo "バケットに置いた量を数えられませんでした（来客名簿のメーターは前の値のまま）" >&2
if [ "$STATUS" -ne 0 ]; then exit "$STATUS"; fi
DELETED="$(run delete "$CUTOFF" "$EXPORTED_ROWS")"
rm -f "$STATE"
echo "DB から消しました: $(field "$DELETED" deleted) 件（$(field "$EXPORTED" firstStartedAt) 〜 $(field "$EXPORTED" lastStartedAt)）"
echo "引っ越したあとの使い具合: $(printf '%s' "$(run plan)" | python3 -c "import json, sys; print(f\"{json.load(sys.stdin)['ratio'] * 100:.1f}\")")%"
SH
chmod 755 /usr/local/sbin/yajutei-archive
cat > /etc/systemd/system/yajutei-archive.service <<'UNIT'
[Unit]
Description=yajutei: move old attack records to Object Storage archive when the DB fills up
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/yajutei-archive
UNIT
cat > /etc/systemd/system/yajutei-archive.timer <<'UNIT'
[Unit]
Description=yajutei: hourly check of the attack records DB usage

[Timer]
OnCalendar=hourly
RandomizedDelaySec=5min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now yajutei-archive.timer

# ---- Tailscale ----
# 本物の SSH を Tailscale の中だけに閉じ込めるために入れる。Docker と同じく、公式の配布元を登録して apt で入れる。
# 網に入れる（tailscale up）のは、自分のアカウントでの承認が要るので、このスクリプトではしない
if ! command -v tailscale >/dev/null; then
  . /etc/os-release
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/${VERSION_CODENAME}.noarmor.gpg" \
    -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/${VERSION_CODENAME}.tailscale-keyring.list" \
    -o /etc/apt/sources.list.d/tailscale.list
  apt-get update
  apt-get install -y tailscale
fi

# ---- 本物の SSH は、Tailscale の住所でだけ待ち受ける ----
# 世界から来る 22 番は、SSH の時間稼ぎに回す（docker/compose.yaml の TARPIT_ALT_*）。そのため本物の SSH は、
# すべての住所ではなく、Tailscale の住所の 22 番だけで待ち受ける。
# Ubuntu 24.04 では ssh.socket が待ち受けを持ち、sshd の ListenAddress から待ち受け先を作る。
# ssh.socket は FreeBind なので、起動した直後で Tailscale の住所がまだ無くても待ち受けられる。
# tailscale up の前（住所がまだ無い）なら飛ばす。tailscale up のあとに、もう一度流す
TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
SSHD_CONF=/etc/ssh/sshd_config.d/60-yajutei-tailscale-only.conf
if [ -n "$TS_IP" ]; then
  WANT="ListenAddress ${TS_IP}"
  if [ "$(cat "$SSHD_CONF" 2>/dev/null)" != "$WANT" ]; then
    printf '%s\n' "$WANT" > "$SSHD_CONF"
    # Tailscale の住所で待ち受け、すべての住所（0.0.0.0・[::]）では待ち受けなくなったかを確かめる。
    # そうなっていなければ元に戻す（入れなくなるのを避ける）。22 番の時間稼ぎ（docker-proxy）は、住所が別なので数えない。
    # 途中で失敗しても、必ず下の確かめと巻き戻しまで進むように、ここでは止めない
    listening=""
    if sshd -t; then
      systemctl daemon-reload || true
      systemctl restart ssh.socket || true
      listening="$(ss -Hltn 'sport = :22' | awk '{print $4}' || true)"
    fi
    if ! grep -qx "${TS_IP}:22" <<<"$listening" || grep -Eqx '(0\.0\.0\.0|\*|\[::\]):22' <<<"$listening"; then
      rm -f "$SSHD_CONF"
      systemctl daemon-reload || true
      systemctl restart ssh.socket || true
      echo "本物の SSH を Tailscale の住所だけで待ち受けられなかったので、元に戻しました（待ち受け: ${listening:-なし}）" >&2
      echo "戻したあとの 22 番の待ち受け: $(ss -Hltn 'sport = :22' | awk '{print $4}' | tr '\n' ' ' || true)" >&2
      exit 1
    fi
  fi
else
  echo "Tailscale の住所がまだ無いので、本物の SSH はすべての住所で待ち受けたままです。tailscale up のあとに、もう一度流してください"
fi

echo "整いました: $(docker --version) / $(docker compose version)"
free -m
