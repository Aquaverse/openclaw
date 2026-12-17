#!/bin/bash
# Installs Ask Pepio Microsoft public-client OAuth metadata into local plugin config.
# Idempotent for both fresh installs and upgrades; shared by PKG postinstall and first launch.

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
ENV_FILE="$APP_PATH/Contents/Resources/outlook-mail.env"
OPENCLAW_BIN="${OPENCLAW_BIN_OVERRIDE:-$PREFIX/bin/openclaw}"
[[ -x "$OPENCLAW_BIN" ]] || exit 0

CLIENT_ID=""
if [[ -f "$ENV_FILE" ]]; then
  CLIENT_ID="$(/usr/bin/grep -E '^ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID=' "$ENV_FILE" \
    | /usr/bin/tail -n1 | /usr/bin/cut -d= -f2- | /usr/bin/tr -d '\r')"
fi

RUNTIME="${NODE_BIN_OVERRIDE:-$APP_PATH/Contents/Resources/runtime/bin/bun}"
[[ -x "$RUNTIME" ]] || RUNTIME="$PREFIX/tools/node/bin/node"
if CLIENT_ID="$CLIENT_ID" "$RUNTIME" \
    "$APP_PATH/Contents/Resources/mac-preset-current.mjs" "$PREFIX" outlook-mail 2>/dev/null; then
  exit 0
fi

ENABLED="$("$OPENCLAW_BIN" config get plugins.entries.outlook-mail.enabled 2>/dev/null \
  | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
  | /usr/bin/grep -v '^$' | /usr/bin/tail -n1)" || true
if [[ -z "$CLIENT_ID" ]]; then
  if [[ "$ENABLED" == "true" ]]; then
    "$OPENCLAW_BIN" config set plugins.entries.outlook-mail.enabled false >/dev/null 2>&1 || exit 0
    [[ "${ASKPEPIO_DEFER_GATEWAY:-0}" == 1 ]] && exit 0
    "$OPENCLAW_BIN" gateway restart --json >/dev/null 2>&1 || true
  fi
  exit 0
fi

CURRENT="$("$OPENCLAW_BIN" config get plugins.entries.outlook-mail.config.oauthClientId 2>/dev/null \
  | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
  | /usr/bin/grep -v '^$' | /usr/bin/tail -n1)" || true
CURRENT="${CURRENT#\"}"
CURRENT="${CURRENT%\"}"
CHANGED=0
if [[ "$CURRENT" != "$CLIENT_ID" ]]; then
  "$OPENCLAW_BIN" config set plugins.entries.outlook-mail.config.oauthClientId "$CLIENT_ID" >/dev/null 2>&1 \
    || exit 0
  CHANGED=1
fi
if [[ "$ENABLED" != "true" ]]; then
  "$OPENCLAW_BIN" config set plugins.entries.outlook-mail.enabled true >/dev/null 2>&1 || exit 0
  CHANGED=1
fi
if [[ "$CHANGED" == "1" ]]; then
  [[ "${ASKPEPIO_DEFER_GATEWAY:-0}" == 1 ]] && exit 0
  "$OPENCLAW_BIN" gateway restart --json >/dev/null 2>&1 || true
fi
exit 0
