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
#   5. server/deploy.sh で罠を立ち上げ（22 番も SSH の時間稼ぎに回す）、Oracle のファイアウォール
#      （VCN → Security → Default Security List → Security rules）で 80・22・2222 番を世界に開く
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
