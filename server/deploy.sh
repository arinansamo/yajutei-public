#!/usr/bin/env bash
# 手元の PC から、今コミットしてあるコードをサーバーに送り、罠・記録係・入口・来客名簿のページを立ち上げ直す。
#   bash server/deploy.sh ubuntu@<サーバーの Tailscale の住所>
#
# - 送り先は Tailscale の住所（100.x.y.z）にする。公開 IP の 22 番は罠（SSH の時間稼ぎ）で、本物の SSH には届かない
# - サーバーには GitHub の鍵を置かない。手元で git archive したものを SSH で送る
# - コミットしていない変更は送らない（送ったものと、リポジトリの中身を食い違わせないため）
# - 記録（/srv/yajutei/data の DB）は、コードのフォルダの外にあるので消えない
# - 世界に開くかどうかは、環境変数で決める。既定は手元（127.0.0.1）だけ。サーバーでは:
#     TRAP_BIND=0.0.0.0 TRAP_PORT=80 VIEWER_BIND=0.0.0.0 \
#       TARPIT_ALT_BIND=<サーバーの中の住所> TARPIT_ALT_PORT=22 TELNET_PORT=23 \
#       DB_MAX_BYTES=<記録の DB の上限（バイト）> \
#       VIEWER_EXCLUDE_SOURCES=<自分たちの IP をカンマ区切り> \
#       bash server/deploy.sh ubuntu@<サーバーの Tailscale の住所>
#   VIEWER_BIND=0.0.0.0 にしても、来客名簿のページには Tailscale からしか届かない（server/setup.sh のファイアウォール）
#   サーバーの中の住所は、公開 IP が向く先（Oracle では 10.0.0.x）。サーバーで `ip -4 route get 1.1.1.1` の src に出る。
#   22 番を時間稼ぎに回す前に、tailscale up のあとで server/setup.sh を流し、本物の SSH を Tailscale の住所だけにしておく
# - GEOIPUPDATE_ACCOUNT_ID=<MaxMind の Account ID> を渡すと、攻撃元の場所の住所録を取り直す箱（geoipupdate）も立ち上げる。
#   鍵は、サーバーの /srv/yajutei/secrets/maxmind-license-key に 1 行で書いておく（server/setup.sh が空のファイルを用意する）
set -euo pipefail

TARGET="${1:?送り先を ubuntu@<サーバー> の形で渡してください}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/yajutei_ed25519}"
TRAP_BIND="${TRAP_BIND:-127.0.0.1}"
TRAP_PORT="${TRAP_PORT:-8080}"
# SSH の時間稼ぎの番号（世界向け）
TARPIT_PORT="${TARPIT_PORT:-2222}"
# SSH の時間稼ぎの 2 つめの入口（サーバーでは、世界向けの 22 番を回す）
TARPIT_ALT_BIND="${TARPIT_ALT_BIND:-127.0.0.1}"
TARPIT_ALT_PORT="${TARPIT_ALT_PORT:-2223}"
# Telnet の時間稼ぎの番号（世界向け。サーバーでは 23）
TELNET_PORT="${TELNET_PORT:-2323}"
# 来客名簿のページの待ち受け先と番号、数えずに除ける送り元
VIEWER_BIND="${VIEWER_BIND:-127.0.0.1}"
VIEWER_PORT="${VIEWER_PORT:-3000}"
VIEWER_EXCLUDE_SOURCES="${VIEWER_EXCLUDE_SOURCES:-}"
# 記録の DB を置くサーバーのフォルダ（docker/compose.yaml の既定と同じ）
RECORDER_DATA_DIR="${RECORDER_DATA_DIR:-/srv/yajutei/data}"
# 記録の DB の上限（バイト）。既定は compose と同じ 10 GiB。記録の置き場のディスク（server/attach-data-volume.sh）を付けたら、
# その大きさに合わせて広げる。DB 本体に加え、毎日のバックアップの写しと圧縮したもの、引っ越しの写しが同じディスクに並ぶので、
# ディスクの 4 分の 1 ほどまでにする（100 GB のディスクなら 25 GiB = 26843545600。毎日のバックアップには「DB の 2 倍 + 1 GiB」の空きが要るため。server/BACKUP.md）
DB_MAX_BYTES="${DB_MAX_BYTES:-10737418240}"
# MaxMind の Account ID。渡したときだけ、住所録を取り直す箱を立ち上げる（compose の profile の geoip）
GEOIPUPDATE_ACCOUNT_ID="${GEOIPUPDATE_ACCOUNT_ID:-}"
MAXMIND_LICENSE_KEY_FILE="${MAXMIND_LICENSE_KEY_FILE:-/srv/yajutei/secrets/maxmind-license-key}"
COMPOSE_PROFILES=""
if [ -n "$GEOIPUPDATE_ACCOUNT_ID" ]; then COMPOSE_PROFILES=geoip; fi
REMOTE_DIR=yajutei

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo "コミットしていない変更があります。コミットしてから送ってください" >&2
  exit 1
fi
COMMIT="$(git rev-parse --short HEAD)"

ssh_() { ssh -i "$SSH_KEY" -o BatchMode=yes "$TARGET" "$@"; }

# 記録の DB を置くフォルダが、記録係（箱の中の node、番号 1000）の持ち物で用意されているかを先に確かめる。
# 無いまま立ち上げると、Docker が root の持ち物で勝手に作ってしまい、記録係が書けずに止まり続ける
if ! ssh_ "test -d ${RECORDER_DATA_DIR} && test \"\$(stat -c %u ${RECORDER_DATA_DIR})\" = 1000"; then
  echo "${TARGET} に ${RECORDER_DATA_DIR} が無いか、持ち主が番号 1000 ではありません。" >&2
  echo "先に server/setup.sh を流すか、サーバーで次を打ってください:" >&2
  echo "  sudo install -d -o 1000 -g 1000 -m 755 ${RECORDER_DATA_DIR}" >&2
  exit 1
fi

# 時間稼ぎの 2 つめの入口の番号で、ほかのもの（本物の SSH など）がすでに待ち受けていないかを先に確かめる。
# ぶつかったまま立ち上げると、入口（edge）が上がらず、罠が全部止まる。前に立ち上げた入口自身（docker-proxy）は数えない
busy="$(ssh_ "sudo ss -Hltnp 'sport = :${TARPIT_ALT_PORT}'" | grep -v docker-proxy |
  awk -v want="${TARPIT_ALT_BIND}:${TARPIT_ALT_PORT}" -v port="${TARPIT_ALT_PORT}" \
    '$4 == want || $4 == "0.0.0.0:" port || $4 == "*:" port || $4 == "[::]:" port' || true)"
if [ -n "$busy" ]; then
  echo "${TARGET} の ${TARPIT_ALT_BIND}:${TARPIT_ALT_PORT} とぶつかる待ち受けが、すでにあります:" >&2
  echo "$busy" >&2
  echo "本物の SSH なら、tailscale up のあとに server/setup.sh を流し直して、Tailscale の住所だけにしてください" >&2
  exit 1
fi

# 住所録を取り直す箱を立ち上げるなら、MaxMind の鍵が書いてあるかを先に確かめる（中身は読まない）。
# 空のまま立ち上げると、箱が鍵を読めずに止まり続ける
if [ -n "$COMPOSE_PROFILES" ] && ! ssh_ "test -s ${MAXMIND_LICENSE_KEY_FILE}"; then
  echo "${TARGET} の ${MAXMIND_LICENSE_KEY_FILE} が無いか、空です。" >&2
  echo "先に server/setup.sh を流し、そのファイルに MaxMind の鍵を 1 行で書いてください" >&2
  exit 1
fi

# サーバーのシェルに渡す環境変数。空白や ; などが入っていても、そのままの値として渡るように引用しておく
COMPOSE_ENV=""
for name in TRAP_BIND TRAP_PORT TARPIT_PORT TARPIT_ALT_BIND TARPIT_ALT_PORT TELNET_PORT VIEWER_BIND VIEWER_PORT VIEWER_EXCLUDE_SOURCES RECORDER_DATA_DIR DB_MAX_BYTES GEOIPUPDATE_ACCOUNT_ID MAXMIND_LICENSE_KEY_FILE COMPOSE_PROFILES; do
  COMPOSE_ENV+="$name=$(printf '%q' "${!name}") "
done

echo "${COMMIT} を ${TARGET} に送ります"
# 前に送ったものは丸ごと入れ替える（消したファイルが残らないように）。記録は /srv/yajutei/data にあるので消えない
git archive --format=tar HEAD | ssh_ "rm -rf ${REMOTE_DIR}.new && mkdir ${REMOTE_DIR}.new && tar -x -C ${REMOTE_DIR}.new && echo ${COMMIT} > ${REMOTE_DIR}.new/.deployed && rm -rf ${REMOTE_DIR} && mv ${REMOTE_DIR}.new ${REMOTE_DIR}"

echo "立ち上げます（罠: ${TRAP_BIND}:${TRAP_PORT}・${TRAP_BIND}:${TARPIT_PORT}・${TARPIT_ALT_BIND}:${TARPIT_ALT_PORT}・${TRAP_BIND}:${TELNET_PORT}、来客名簿のページ: ${VIEWER_BIND}:${VIEWER_PORT}）"
ssh_ "cd ${REMOTE_DIR} && ${COMPOSE_ENV} docker compose -f docker/compose.yaml up -d --build --wait --wait-timeout 300 --remove-orphans"
# 入口の nginx は、設定ファイル（docker/nginx.conf）を外から差し込んでいる。フォルダごと入れ替えたので、
# 作り直さないと消えた古いファイルを見続け、nginx.conf だけ変えても効かない。入口だけは毎回作り直す
ssh_ "cd ${REMOTE_DIR} && ${COMPOSE_ENV} docker compose -f docker/compose.yaml up -d --wait --no-deps --force-recreate edge"
ssh_ "docker compose -f ${REMOTE_DIR}/docker/compose.yaml ps --format 'table {{.Service}}\t{{.Status}}'"
