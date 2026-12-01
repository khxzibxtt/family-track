#!/usr/bin/env bash
set -e

Y9A_HOST="${1:-y9a}"
SSH_CFG="/data/user/0/com.agy/files/.ssh/config"
BUNDLE="/storage/emulated/0/Download/family-track-server.tar.gz"

echo "=== Deploying FamilyTrack Server + DB to Huawei Y9a ($Y9A_HOST) ==="
ssh -F "$SSH_CFG" "$Y9A_HOST" "mkdir -p ~/family-track"
scp -F "$SSH_CFG" "$BUNDLE" "$Y9A_HOST:~/family-track/family-track-server.tar.gz"

ssh -F "$SSH_CFG" "$Y9A_HOST" '
  cd ~/family-track
  tar -xzf family-track-server.tar.gz
  cd server
  npm install --production

  tmux kill-session -t familytrack_srv 2>/dev/null || true
  tmux new-session -d -s familytrack_srv "cd ~/family-track/server && node server.js"

  tmux kill-session -t familytrack_tun 2>/dev/null || true
  tmux new-session -d -s familytrack_tun "cloudflared tunnel --url http://localhost:3000 --no-autoupdate 2>&1 | tee ~/family-track/tunnel.log"

  sleep 5
  echo "=== Live Public URL ==="
  grep -oE "https://[a-zA-Z0-9.-]+\.trycloudflare\.com" ~/family-track/tunnel.log | head -n 1 || cat ~/family-track/tunnel.log | tail -n 15
'
