#!/usr/bin/env bash
# deploy-plugin.sh — sync + reinstall the agents-workers OpenClaw plugin remotely
# Usage: ./deploy-plugin.sh

set -euo pipefail

# ── Config ────────────────────────────────────────────────────────────────────
SERVER_USER="servidor"
SERVER_HOST="192.168.100.83"
SERVER_PASS="123456"
REMOTE_DIR="~/agents-workers-openclaw-plugin"
LOCAL_PLUGIN_DIR="$(cd "$(dirname "$0")/openclaw-plugin" && pwd)"

# ── Helpers ───────────────────────────────────────────────────────────────────
bold() { printf '\033[1m%s\033[0m\n' "$*"; }
step() { printf '\n\033[1;36m▸ %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
err()  { printf '\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

# Write an expect script to a temp file and run it, then clean up.
# Usage: run_expect <expect_script_content>
run_expect() {
  local tmp
  tmp="$(mktemp /tmp/deploy_expect_XXXXX.exp)"
  printf '%s\n' "$1" > "$tmp"
  expect "$tmp" || true
  rm -f "$tmp"
}

# rsync local plugin dir → remote (no shell quoting issues)
do_rsync() {
  run_expect "
set timeout 60
spawn rsync -avz --delete --exclude=node_modules \\
  ${LOCAL_PLUGIN_DIR}/ \\
  ${SERVER_USER}@${SERVER_HOST}:${REMOTE_DIR}/
expect {
  \"password:\" { send \"${SERVER_PASS}\\r\" ; exp_continue }
  eof
}
"
}

# Run a multiline bash script remotely.
# Strategy: write the script to a local temp file, rsync it, then execute it.
do_remote_script() {
  local label="$1"
  local script="$2"

  # Write script to local temp file
  local local_tmp
  local_tmp="$(mktemp /tmp/deploy_remote_XXXXX.sh)"
  printf '%s\n' "$script" > "$local_tmp"

  # rsync the script to the server
  run_expect "
set timeout 30
spawn rsync -q ${local_tmp} ${SERVER_USER}@${SERVER_HOST}:/tmp/deploy_step.sh
expect {
  \"password:\" { send \"${SERVER_PASS}\\r\" ; exp_continue }
  eof
}
"

  # Execute it
  run_expect "
set timeout 120
spawn ssh -o StrictHostKeyChecking=no ${SERVER_USER}@${SERVER_HOST} \"bash /tmp/deploy_step.sh\"
expect {
  \"password:\" { send \"${SERVER_PASS}\\r\" ; exp_continue }
  eof
}
"
  rm -f "$local_tmp"
}

# ── Remote scripts (plain bash, no quoting acrobatics) ───────────────────────

SCRIPT_INSTALL='#!/usr/bin/env bash
set -euo pipefail

# Load nvm and switch to Node 22 (required by openclaw)
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"
# Pick the highest v22.x available, or install it
NVM_NODE=$(ls "$NVM_DIR/versions/node" 2>/dev/null | grep "^v22" | sort -V | tail -1 || true)
if [ -n "$NVM_NODE" ]; then
  nvm use "$NVM_NODE" >/dev/null 2>&1 || true
else
  echo "No Node 22 found via nvm — installing..."
  nvm install 22 && nvm use 22
fi
echo "Node: $(node --version)  npm: $(npm --version)"

# Resolve openclaw binary
OC_BIN="$(command -v openclaw 2>/dev/null || true)"
if [ -z "$OC_BIN" ]; then
  echo "ERROR: openclaw binary not found after nvm setup" >&2
  exit 1
fi
echo "Using openclaw: $OC_BIN"

# GHSA-xw77-45gv-p728: subagent no plugin usava cliente sintético; fix em >=2026.3.11 (propaga cliente gateway real).
NODE_ROOT="$(dirname "$(dirname "$OC_BIN")")"
OC_PKG="$NODE_ROOT/lib/node_modules/openclaw/package.json"
if [ -f "$OC_PKG" ]; then
  OC_VER=$(node -p "require(\"$OC_PKG\").version")
  echo "OpenClaw package version: $OC_VER"
  if [ "$(printf "%s\\n" "$OC_VER" "2026.3.11" | sort -V | head -n1)" = "$OC_VER" ] && [ "$OC_VER" != "2026.3.11" ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" >&2
    echo "WARNING: OpenClaw $OC_VER < 2026.3.11 — afectado por GHSA-xw77-45gv-p728." >&2
    echo "Actualiza: npm install -g openclaw@2026.4.1 && systemctl --user restart openclaw-gateway" >&2
    echo "Ou localmente: ./deploy-plugin.sh --upgrade-openclaw-only" >&2
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" >&2
  fi
else
  echo "WARNING: não foi possível ler $OC_PKG — verifica a versão do OpenClaw manualmente." >&2
fi

cd ~/agents-workers-openclaw-plugin
"$OC_BIN" plugins install -l . 2>&1 | tail -10
echo "INSTALL_OK"
'

SCRIPT_UPGRADE_OPENCLAW='#!/usr/bin/env bash
set -euo pipefail
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"
NVM_NODE=$(ls "$NVM_DIR/versions/node" 2>/dev/null | grep "^v22" | sort -V | tail -1 || true)
if [ -n "$NVM_NODE" ]; then
  nvm use "$NVM_NODE" >/dev/null 2>&1 || true
fi
echo "Node: $(node --version)"
echo "Installing openclaw@2026.4.1 (patched GHSA-xw77-45gv-p728, >=2026.3.11)..."
npm install -g openclaw@2026.4.1
command -v openclaw >/dev/null && openclaw --version 2>&1 | head -3 || true
systemctl --user restart openclaw-gateway
sleep 3
systemctl --user status openclaw-gateway --no-pager | head -22
'

SCRIPT_DEDUP='#!/usr/bin/env bash
set -euo pipefail
cfg="$HOME/.openclaw/openclaw.json"
if [ ! -f "$cfg" ]; then
  echo "openclaw.json not found — skipping dedup"
  exit 0
fi
jq ".plugins.load.paths |= (map(.) | unique)" "$cfg" > "$cfg.tmp" && mv "$cfg.tmp" "$cfg"
echo "Deduplicated plugin paths: $(jq -r ".plugins.load.paths | length" "$cfg") paths"
'

SCRIPT_RESTART='#!/usr/bin/env bash
set -euo pipefail
systemctl --user restart openclaw-gateway
sleep 3
systemctl --user status openclaw-gateway --no-pager | head -20
'

# Enable POST /v1/chat/completions (extension uses this instead of plugin subagent for workers).
SCRIPT_ENABLE_CHAT='#!/usr/bin/env bash
set -euo pipefail
cfg="$HOME/.openclaw/openclaw.json"
if [ ! -f "$cfg" ]; then
  echo "ERROR: $cfg not found" >&2
  exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "ERROR: jq is required (sudo apt install jq)" >&2
  exit 1
fi
cp "$cfg" "${cfg}.bak.enable-chat-$(date +%Y%m%d%H%M%S)"
jq "
  .gateway = (.gateway // {}) |
  .gateway.http = (.gateway.http // {}) |
  .gateway.http.endpoints = (.gateway.http.endpoints // {}) |
  .gateway.http.endpoints.chatCompletions = (.gateway.http.endpoints.chatCompletions // {}) |
  .gateway.http.endpoints.chatCompletions.enabled = true
" "$cfg" > "${cfg}.tmp" && mv "${cfg}.tmp" "$cfg"
echo "gateway.http.endpoints.chatCompletions.enabled = $(jq -r ".gateway.http.endpoints.chatCompletions.enabled // \"null\"" "$cfg")"
systemctl --user restart openclaw-gateway
sleep 3
systemctl --user status openclaw-gateway --no-pager | head -18
'

SCRIPT_FETCH_LOGS='#!/usr/bin/env bash
set -euo pipefail
echo "========== systemctl --user openclaw-gateway (last 120 lines, since 3h) =========="
journalctl --user -u openclaw-gateway -n 120 --no-pager --since "3 hours ago" 2>/dev/null || journalctl --user -u openclaw-gateway -n 120 --no-pager 2>/dev/null || true
echo ""
echo "========== grep agents-workers / subagent / ingest / FAILED (last 3h) =========="
journalctl --user -u openclaw-gateway --since "3 hours ago" --no-pager 2>/dev/null | grep -E "agents-workers|subagent|ingest-chat|chat completions|FAILED|gateway request|error" | tail -60 || true
echo ""
echo "========== /tmp/openclaw log file (tail) =========="
LOGF="$HOME/.openclaw/logs/openclaw-$(date +%Y-%m-%d).log"
if [ ! -f "$LOGF" ]; then LOGF="/tmp/openclaw/openclaw-$(date +%Y-%m-%d).log"; fi
if [ -f "$LOGF" ]; then tail -80 "$LOGF"; else echo "no log at ~/.openclaw/logs or /tmp/openclaw"; ls -la /tmp/openclaw 2>/dev/null || true; fi
echo ""
echo "========== openclaw version =========="
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"
command -v openclaw >/dev/null && openclaw --version 2>&1 | head -3 || echo "openclaw not in PATH"
NODE_ROOT="$(dirname "$(dirname "$(command -v openclaw 2>/dev/null || echo /)")")"
OC_PKG="$NODE_ROOT/lib/node_modules/openclaw/package.json"
if [ -f "$OC_PKG" ]; then echo "npm package:"; node -p "require(\"$OC_PKG\").version"; fi
'

# ── Main ──────────────────────────────────────────────────────────────────────
if [ "${1:-}" = "--fetch-logs" ]; then
  bold "═══════════════════════════════════════════"
  bold " OpenClaw gateway — logs (SSH)            "
  bold "═══════════════════════════════════════════"
  step "SSH → ${SERVER_USER}@${SERVER_HOST}"
  do_remote_script "fetch-logs" "$SCRIPT_FETCH_LOGS"
  exit 0
fi

if [ "${1:-}" = "--enable-chat-completions-only" ]; then
  bold "═══════════════════════════════════════════"
  bold " OpenClaw — enable /v1/chat/completions   "
  bold "═══════════════════════════════════════════"
  step "SSH → ${SERVER_USER}@${SERVER_HOST}  (~/.openclaw/openclaw.json + restart)"
  do_remote_script "enable-chat" "$SCRIPT_ENABLE_CHAT"
  ok "Gateway restarted with chat completions enabled"
  exit 0
fi

if [ "${1:-}" = "--upgrade-openclaw-only" ]; then
  bold "═══════════════════════════════════════════"
  bold " OpenClaw — upgrade (GHSA-xw77-45gv-p728)  "
  bold "═══════════════════════════════════════════"
  step "SSH → ${SERVER_USER}@${SERVER_HOST}  npm install -g openclaw@2026.4.1 + restart"
  do_remote_script "upgrade-openclaw" "$SCRIPT_UPGRADE_OPENCLAW"
  ok "OpenClaw upgraded and gateway restarted"
  exit 0
fi

bold "═══════════════════════════════════════════"
bold " Agents Workers — Deploy OpenClaw Plugin   "
bold "═══════════════════════════════════════════"

step "1/4  Syncing source files via rsync"
do_rsync
ok "Files synced → ${SERVER_HOST}:${REMOTE_DIR}"

step "2/4  Installing plugin in OpenClaw"
do_remote_script "install" "$SCRIPT_INSTALL"
ok "Plugin installed"

step "3/4  Deduplicating plugin paths in openclaw.json"
do_remote_script "dedup" "$SCRIPT_DEDUP"
ok "Config cleaned"

step "4/4  Restarting OpenClaw gateway"
do_remote_script "restart" "$SCRIPT_RESTART"
ok "Gateway restarted"

PLUGIN_VERSION="$(python3 -c "import json,sys; print(json.load(open('${LOCAL_PLUGIN_DIR}/package.json'))['version'])" 2>/dev/null || grep '"version"' "${LOCAL_PLUGIN_DIR}/package.json" | head -1 | sed 's/.*"\([0-9.]*\)".*/\1/')"

printf '\n'
bold "Done — plugin v${PLUGIN_VERSION} is live on ${SERVER_HOST}"
