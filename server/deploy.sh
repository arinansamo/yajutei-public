#!/usr/bin/env bash
# 手元の PC から、今コミットしてあるコードをサーバーに送り、罠・記録係・入口を立ち上げ直す。
#   bash server/deploy.sh ubuntu@<サーバーの Tailscale の住所>
#
# - 送り先は Tailscale の住所（100.x.y.z）にする。公開 IP の 22 番は閉じてあるので届かない
# - サーバーには GitHub の鍵を置かない。手元で git archive したものを SSH で送る
# - コミットしていない変更は送らない（送ったものと、リポジトリの中身を食い違わせないため）
# - 記録（recorder-data ボリューム）は消さない
# - 世界に開くかどうかは、環境変数で決める。既定は手元（127.0.0.1:8080）だけ:
#     TRAP_BIND=0.0.0.0 TRAP_PORT=80 bash server/deploy.sh ubuntu@<サーバーの Tailscale の住所>
set -euo pipefail

TARGET="${1:?送り先を ubuntu@<サーバー> の形で渡してください}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/yajutei_ed25519}"
TRAP_BIND="${TRAP_BIND:-127.0.0.1}"
TRAP_PORT="${TRAP_PORT:-8080}"
REMOTE_DIR=yajutei

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo "コミットしていない変更があります。コミットしてから送ってください" >&2
  exit 1
fi
COMMIT="$(git rev-parse --short HEAD)"

ssh_() { ssh -i "$SSH_KEY" -o BatchMode=yes "$TARGET" "$@"; }

echo "${COMMIT} を ${TARGET} に送ります"
# 前に送ったものは丸ごと入れ替える（消したファイルが残らないように）。記録は Docker のボリュームにあるので消えない
git archive --format=tar HEAD | ssh_ "rm -rf ${REMOTE_DIR}.new && mkdir ${REMOTE_DIR}.new && tar -x -C ${REMOTE_DIR}.new && echo ${COMMIT} > ${REMOTE_DIR}.new/.deployed && rm -rf ${REMOTE_DIR} && mv ${REMOTE_DIR}.new ${REMOTE_DIR}"

echo "立ち上げます（待ち受け: ${TRAP_BIND}:${TRAP_PORT}）"
ssh_ "cd ${REMOTE_DIR} && TRAP_BIND=${TRAP_BIND} TRAP_PORT=${TRAP_PORT} docker compose -f docker/compose.yaml up -d --build --wait --wait-timeout 300 --remove-orphans"
# 入口の nginx は、設定ファイル（docker/nginx.conf）を外から差し込んでいる。フォルダごと入れ替えたので、
# 作り直さないと消えた古いファイルを見続け、nginx.conf だけ変えても効かない。入口だけは毎回作り直す
ssh_ "cd ${REMOTE_DIR} && TRAP_BIND=${TRAP_BIND} TRAP_PORT=${TRAP_PORT} docker compose -f docker/compose.yaml up -d --wait --no-deps --force-recreate edge"
ssh_ "docker compose -f ${REMOTE_DIR}/docker/compose.yaml ps --format 'table {{.Service}}\t{{.Status}}'"
