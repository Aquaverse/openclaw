#!/bin/bash
# Installs Ask Pepio Google Desktop OAuth public-client metadata into local Gateway
# config. PKCE, not the generated Desktop client secret, protects authorization
# codes. This script is idempotent and is shared by PKG postinstall and first launch.

set -uo pipefail

APP_PATH=""
PREFIX=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-path) APP_PATH="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    *) shift ;;
  esac
done

[[ -n "$APP_PATH" && -d "$APP_PATH" && -n "$PREFIX" ]] || exit 0
ENV_FILE="$APP_PATH/Contents/Resources/google-workspace.env"
OPENCLAW_BIN="${OPENCLAW_BIN_OVERRIDE:-$PREFIX/bin/openclaw}"
[[ -x "$OPENCLAW_BIN" ]] || exit 0

CLIENT_ID=""
CLIENT_SECRET=""
if [[ -f "$ENV_FILE" ]]; then
  CLIENT_ID="$(/usr/bin/grep -E '^ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID=' "$ENV_FILE" \
    | /usr/bin/tail -n1 | /usr/bin/cut -d= -f2- | /usr/bin/tr -d '\r')"
  CLIENT_SECRET="$(/usr/bin/grep -E '^ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET=' "$ENV_FILE" \
    | /usr/bin/tail -n1 | /usr/bin/cut -d= -f2- | /usr/bin/tr -d '\r')"
fi

RUNTIME="${NODE_BIN_OVERRIDE:-$APP_PATH/Contents/Resources/runtime/bin/bun}"
# The PKG already verified and started this Node binary. Avoid launching
# another newly installed runtime just to compare three literal values.
if [[ -z "${NODE_BIN_OVERRIDE:-}" && "${OPENCLAW_MAC_PKG_POSTINSTALL:-}" == 1 && -x "$PREFIX/tools/node/bin/node" ]]; then
  RUNTIME="$PREFIX/tools/node/bin/node"
fi
[[ -x "$RUNTIME" ]] || RUNTIME="$PREFIX/tools/node/bin/node"
CHECK_START=$SECONDS
if CLIENT_ID="$CLIENT_ID" CLIENT_SECRET="${CLIENT_SECRET:-}" "$RUNTIME" \
    "$APP_PATH/Contents/Resources/mac-preset-current.mjs" "$PREFIX" google-workspace 2>/dev/null; then
  echo "[install] phase=preset.googleCheck mode=current durationSec=$((SECONDS - CHECK_START))"
  exit 0
else
  echo "[install] phase=preset.googleCheck mode=cli status=$? durationSec=$((SECONDS - CHECK_START))"
fi

if [[ -z "$CLIENT_ID" || -z "$CLIENT_SECRET" ]]; then
  ENABLED="$("$OPENCLAW_BIN" config get plugins.entries.google-workspace.enabled 2>/dev/null | /usr/bin/tail -n1)" || true
  [[ "$ENABLED" == "true" ]] || exit 0
  RESULT="$(NO_COLOR=1 "$OPENCLAW_BIN" config set plugins.entries.google-workspace.enabled false 2>/dev/null)" || exit 0
else
  # config get redacts oauthClientSecret. Let the config owner compare the
  # complete preset before committing, including secret-only rotations.
  BATCH="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/askpepio-google.XXXXXXXX")" || exit 0
  trap '/bin/rm -f "$BATCH"' EXIT
  CLIENT_ID="$CLIENT_ID" CLIENT_SECRET="$CLIENT_SECRET" "$RUNTIME" -e '
    const prefix = "plugins.entries.google-workspace.";
    process.stdout.write(JSON.stringify([
      {path: prefix + "config.oauthClientId", value: process.env.CLIENT_ID},
      {path: prefix + "config.oauthClientSecret", value: process.env.CLIENT_SECRET},
      {path: prefix + "enabled", value: true},
    ]));
  ' >"$BATCH" || exit 0
  RESULT="$(NO_COLOR=1 "$OPENCLAW_BIN" config set --batch-file "$BATCH" 2>/dev/null)" || exit 0
fi
# The CLI reports when a manual restart is required. Hot reloads and restarts
# already scheduled by config.patch must not interrupt the opening dashboard.
if [[ "${ASKPEPIO_DEFER_GATEWAY:-0}" != 1 && "$RESULT" == *"Restart the gateway to apply." ]]; then
  "$OPENCLAW_BIN" gateway restart --json >/dev/null 2>&1 || true
fi
exit 0
