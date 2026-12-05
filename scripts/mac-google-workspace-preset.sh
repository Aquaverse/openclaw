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

ENABLED="$("$OPENCLAW_BIN" config get plugins.entries.google-workspace.enabled 2>/dev/null \
  | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
  | /usr/bin/grep -v '^$' | /usr/bin/tail -n1)" || true
if [[ -z "$CLIENT_ID" || -z "$CLIENT_SECRET" ]]; then
  if [[ "$ENABLED" == "true" ]]; then
    "$OPENCLAW_BIN" config set plugins.entries.google-workspace.enabled false >/dev/null 2>&1 \
      || exit 0
    "$OPENCLAW_BIN" gateway restart --json >/dev/null 2>&1 || true
  fi
  exit 0
fi

CURRENT="$("$OPENCLAW_BIN" config get plugins.entries.google-workspace.config.oauthClientId 2>/dev/null \
  | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
  | /usr/bin/grep -v '^$' | /usr/bin/tail -n1)" || true
CURRENT="${CURRENT#\"}"
CURRENT="${CURRENT%\"}"
CURRENT_SECRET="$("$OPENCLAW_BIN" config get plugins.entries.google-workspace.config.oauthClientSecret 2>/dev/null \
  | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
  | /usr/bin/grep -v '^$' | /usr/bin/tail -n1)" || true
CURRENT_SECRET="${CURRENT_SECRET#\"}"
CURRENT_SECRET="${CURRENT_SECRET%\"}"
CHANGED=0
if [[ "$CURRENT" != "$CLIENT_ID" ]]; then
  "$OPENCLAW_BIN" config set plugins.entries.google-workspace.config.oauthClientId "$CLIENT_ID" >/dev/null 2>&1 \
    || exit 0
  CHANGED=1
fi
if [[ "$CURRENT_SECRET" != "$CLIENT_SECRET" ]]; then
  "$OPENCLAW_BIN" config set plugins.entries.google-workspace.config.oauthClientSecret "$CLIENT_SECRET" >/dev/null 2>&1 \
    || exit 0
  CHANGED=1
fi
if [[ "$ENABLED" != "true" ]]; then
  "$OPENCLAW_BIN" config set plugins.entries.google-workspace.enabled true >/dev/null 2>&1 || exit 0
  CHANGED=1
fi
if [[ "$CHANGED" == "1" ]]; then
  "$OPENCLAW_BIN" gateway restart --json >/dev/null 2>&1 || true
fi
exit 0
