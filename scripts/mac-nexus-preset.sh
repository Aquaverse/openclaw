#!/bin/bash
# Nexus Agent Core preset (best-effort, idempotent): turns the bundled Nexus plugin on for this user, so a fresh
# install of OpenClaw.app has Nexus working in the UI without the user touching `openclaw config`.
#
# It does exactly six things, all through the `openclaw` CLI the installer put in <prefix>/bin:
#   1. `plugins enable nexus-agent-core`
#   2. turns on the feature switches named by the build (default: tasks, decisions, claims, preferences, watchers, vault, goals, evidence bytes)
#   3. makes sure the demo provider is the fake one (`fakeProviderMode` = "ok": no real external effect, ever)
#   4. appends Nexus' tools to `tools.alsoAllow`, keeping every entry already there and never duplicating
#   5. allows the browser to recognize RFC 2544 fake-IP proxy addresses without allowing other private networks
#   6. applies the same narrow fake-IP compatibility to web fetches
# then restarts the gateway once, only when it actually wrote something: every value is read first and left alone when
# it already is the target, so a second run (or a machine configured by hand) changes nothing and restarts nothing.
#
# It runs only when the build baked Contents/Resources/nexus-preset.env with NEXUS_PRESET=1 (installer.env key
# OPENCLAW_INSTALLER_NEXUS_PRESET=1, or the same variable in the build environment); otherwise it is a silent no-op.
# It is applied in full only on a fresh install (no marker). A later preset version advances the marker without
# rewriting an existing Nexus entry, so user-owned switches and tool choices survive upgrades. If a historical
# migration removed the entire entry, the upgrade restores the preset once.
# A build with a LOWER version than the marker (downgrade) changes nothing at all.
#
# Called from scripts/mac-pkg-postinstall.sh (after onboarding) and from scripts/mac-llama-fallback-setup.sh, which
# OpenClaw.app starts on every launch; both already run as the logged-in user. Never exits non-zero.
#
# Usage: mac-nexus-preset.sh --app-path <OpenClaw.app> --prefix <~/.openclaw> [--repair-missing]

set -uo pipefail

APP_PATH=""
PREFIX=""
REPAIR_MISSING=0
ACCOUNT_STARTUP=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-path) APP_PATH="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --account-startup) ACCOUNT_STARTUP=1; REPAIR_MISSING=1; shift ;;
    --repair-missing) REPAIR_MISSING=1; shift ;;
    *) shift ;;
  esac
done

LOG_FILE="${OPENCLAW_NEXUS_PRESET_LOG:-${OPENCLAW_PRODUCT_LOG_DIR:-$HOME/Library/Logs/OpenClaw}/askpepio-preset.log}"
if [[ -z "${OPENCLAW_NEXUS_PRESET_LOG:-}" && "${LOG_FILE%/*}" == */AskPepio ]]; then
  LOG_FILE="${LOG_FILE%.log}-$(/bin/date +%Y-%m-%d).log"
fi
mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >>"$LOG_FILE" 2>/dev/null || true
}
soft_exit() {
  log "WARN: $* -- Nexus preset not (fully) applied; will retry on the next launch."
  exit 0
}

[[ -n "$APP_PATH" && -d "$APP_PATH" ]] || exit 0
[[ -n "$PREFIX" ]] || exit 0

ENV_FILE="$APP_PATH/Contents/Resources/nexus-preset.env"
[[ -f "$ENV_FILE" ]] || exit 0

# Data, not code: read single keys, never `source` it.
read_key() {
  /usr/bin/grep -E "^$1=" "$ENV_FILE" | /usr/bin/tail -n1 | /usr/bin/cut -d'=' -f2- | /usr/bin/tr -d '\r'
}
[[ "$(read_key NEXUS_PRESET)" == "1" ]] || exit 0
PRESET_VERSION="$(read_key NEXUS_PRESET_VERSION)"
PRESET_VERSION="${PRESET_VERSION:-1}"
SWITCHES="$(read_key NEXUS_PRESET_SWITCHES)"
SWITCHES="${SWITCHES:-worksEnabled,decisionsEnabled,claimsEnabled,preferencesEnabled,watchersEnabled,vaultEnabled,goalsEnabled,evidenceBlobsEnabled}"

MARKER="$PREFIX/.nexus-preset-applied"
MARKER_VERSION=""
[[ -f "$MARKER" ]] && MARKER_VERSION="$(/bin/cat "$MARKER" 2>/dev/null)"
if [[ "$MARKER_VERSION" == "$PRESET_VERSION" && "$REPAIR_MISSING" != "1" ]]; then
  exit 0
fi
# Downgrade: this build is older than the preset already applied here. Leave the user's configuration exactly as it is:
# no switch is turned on, no tool is added, the gateway is not restarted, and the marker keeps the higher version (so
# installing the newer build again is a plain no-op).
if [[ "$MARKER_VERSION" =~ ^[0-9]+$ && "$PRESET_VERSION" =~ ^[0-9]+$ ]] \
  && ((10#$MARKER_VERSION > 10#$PRESET_VERSION)); then
  log "Preset v$MARKER_VERSION is already applied and this build carries v$PRESET_VERSION (downgrade): configuration left untouched"
  exit 0
fi

OPENCLAW_BIN="${OPENCLAW_BIN_OVERRIDE:-$PREFIX/bin/openclaw}"
NODE_BIN="${NODE_BIN_OVERRIDE:-$PREFIX/tools/node/bin/node}"
if [[ "$ACCOUNT_STARTUP" == 1 ]]; then
  # Account profiles can have a config before they have a managed CLI installation.
  RUNTIME="$APP_PATH/Contents/Resources/runtime"
  NODE_BIN="$RUNTIME/bin/bun"
  CLI=("$NODE_BIN" "$RUNTIME/lib/node_modules/openclaw/openclaw.mjs")
  export OPENCLAW_SQLITE_LIBRARY="$RUNTIME/lib/libsqlite3.dylib"
else
  CLI=("$OPENCLAW_BIN")
  [[ -x "$OPENCLAW_BIN" ]] || soft_exit "$OPENCLAW_BIN not found (CLI install must finish first)"
fi
[[ -x "$NODE_BIN" ]] || soft_exit "$NODE_BIN not found (Node install must finish first)"

# The tools Nexus registers (extensions/nexus-agent-core: *_TOOL_NAMES). The extension's manifest test keeps this
# list in step with the plugin; `nexus_spike_probe` is a Stage 0 probe and is deliberately not listed.
NEXUS_TOOLS="nexus_task_reserve nexus_task_create nexus_task_get nexus_task_update nexus_task_note nexus_task_search nexus_action_prepare nexus_action_authorize nexus_decision_request nexus_action_commit nexus_claim_add nexus_evidence_add nexus_claim_verify nexus_preference_get nexus_preference_set nexus_preference_confirm nexus_watch_create nexus_watch_cancel nexus_watch_report nexus_file_search nexus_file_get nexus_file_attach nexus_goal_search nexus_goal_get nexus_goal_create nexus_goal_propose nexus_goal_entry_add nexus_goal_link nexus_goal_review nexus_work_search nexus_work_get nexus_work_update nexus_work_link nexus_commitment_record nexus_commitment_get nexus_commitment_search nexus_commitment_add_helper nexus_commitment_choose_responsible nexus_counterpart_ensure nexus_counterpart_get nexus_counterpart_search nexus_schedule_check_report nexus_schedule_propose nexus_schedule_get"

log "=================================================="
log "Nexus preset v$PRESET_VERSION starting (switches: $SWITCHES)"

oc() { "${CLI[@]}" "$@" >>"$LOG_FILE" 2>&1; }

if [[ "$MARKER_VERSION" == "$PRESET_VERSION" ]] &&
    "$NODE_BIN" "$APP_PATH/Contents/Resources/mac-preset-current.mjs" "$PREFIX" nexus-agent-core 2>/dev/null; then
  [[ "$ACCOUNT_STARTUP" != 1 ]] || echo "nexus-current"
  exit 0
fi

CHANGED=0
P="plugins.entries.nexus-agent-core"

# Current value of a config path as a bare scalar ("true", "ok"), or empty when unset/unreadable. The CLI prints the
# value as JSON; surrounding quotes and blank lines are dropped.
cfg_get() {
  local out
  out="$("${CLI[@]}" config get "$1" 2>/dev/null | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | /usr/bin/grep -v '^$' | /usr/bin/tail -n1)" || true
  out="${out#\"}"
  out="${out%\"}"
  printf '%s' "$out"
}

# Write only when the stored value differs. $1 path, $2 expected bare value, $3 value to write, $4 extra flag (optional).
ensure() {
  if [[ "$(cfg_get "$1")" == "$2" ]]; then
    log "already set: $1 = $2"
    return 0
  fi
  if [[ -n "${4:-}" ]]; then
    oc config set "$1" "$3" "$4" || return 1
  else
    oc config set "$1" "$3" || return 1
  fi
  CHANGED=1
  log "set: $1 = $2"
}

# Versioned installer defaults fill only an absent value. An operator's explicit false is authoritative and survives
# upgrades; after this preset version is recorded, deleting either key also remains a user-owned choice.
ensure_if_unset() {
  local current
  current="$(cfg_get "$1")"
  if [[ -n "$current" && "$current" != "null" && "$current" != "undefined" ]]; then
    log "preserved: $1 = $current"
    return 0
  fi
  oc config set "$1" "$2" || return 1
  CHANGED=1
  log "set installer default: $1 = $2"
}

restart_gateway_if_changed() {
  if [[ "$CHANGED" != "1" ]]; then
    log "Nothing to change; gateway left running"
    return 0
  fi
  if [[ "$ACCOUNT_STARTUP" == 1 || "${ASKPEPIO_DEFER_GATEWAY:-0}" == 1 ]]; then
    return 0 # The app starts the selected Gateway after this script completes.
  fi
  if oc gateway restart; then
    log "Gateway restarted"
  else
    log "Gateway restart skipped or failed (not running yet?); the new config applies at its next start"
  fi
}

# Preset v7 adds narrow compatibility for trusted fake-IP proxy stacks such as Clash and Surge. Never broaden all
# private-network access, and never overwrite an explicit operator choice.
if [[ "$MARKER_VERSION" != "$PRESET_VERSION" ]]; then
  ensure_if_unset browser.ssrfPolicy.allowRfc2544BenchmarkRange true \
    || soft_exit "configuring browser RFC 2544 fake-IP compatibility failed"
  ensure_if_unset tools.web.fetch.ssrfPolicy.allowRfc2544BenchmarkRange true \
    || soft_exit "configuring web fetch RFC 2544 fake-IP compatibility failed"
fi

# An existing marker means this is an upgrade or a repeated launch, not initial provisioning. Preserve the whole
# user-owned entry when it still exists. Do not trust the marker alone: a historical migration or interrupted repair
# may have removed the entry after the marker was written, and that removes both the Nexus tab and its rail items.
# Only that missing-entry case replays the full preset.
batch_new_entry=0
if [[ "$MARKER_VERSION" != "applying" && ( -n "$MARKER_VERSION" || "$ACCOUNT_STARTUP" == 1 || "${OPENCLAW_MAC_PKG_POSTINSTALL:-0}" == 1 ) ]]; then
  ENTRY_STATE="$("${CLI[@]}" config get plugins.entries --json 2>/dev/null)" \
    || {
      # A newly provisioned account may not have any plugin entries yet.
      if [[ "$ENTRY_STATE" == *"Config path is valid but unset: plugins.entries."* ]]; then
        ENTRY_STATE="{}"
      else
        soft_exit "could not inspect existing plugin configuration"
      fi
    }
  printf '%s' "$ENTRY_STATE" | "$NODE_BIN" -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const entries = JSON.parse(raw);
    process.exit(entries && typeof entries === "object" && !Array.isArray(entries) &&
      Object.prototype.hasOwnProperty.call(entries, "nexus-agent-core") ? 0 : 10);
  } catch {
    process.exit(2);
  }
});
'
  ENTRY_STATUS=$?
  case "$ENTRY_STATUS" in
    0)
      if [[ "$MARKER_VERSION" == "$PRESET_VERSION" ]]; then
        # Distinguish a verified entry from the installer's best-effort soft exits.
        [[ "$ACCOUNT_STARTUP" != 1 ]] || echo "nexus-current"
        exit 0
      fi
      printf '%s' "$PRESET_VERSION" >"$MARKER" 2>/dev/null \
        || log "WARN: could not write $MARKER (preset will inspect the entry again next launch)"
      log "Nexus entry already exists; preserved user configuration and advanced the preset marker to v$PRESET_VERSION"
      restart_gateway_if_changed
      exit 0
      ;;
    10)
      batch_new_entry=1
      log "Nexus entry is missing; restoring the bundled preset without touching other plugin entries"
      ;;
    *) soft_exit "existing plugin configuration was not valid JSON" ;;
  esac
fi

# If the app quits between enabling the plugin and applying the switches, resume
# this same preset. Its partially written entry is not a user-customized one.
if [[ $batch_new_entry == 1 || "$ACCOUNT_STARTUP" == 1 ]]; then
  printf '%s' applying >"$MARKER" || soft_exit "could not record account preset progress"
fi

# 1. Enable the plugin.
if [[ "$batch_new_entry" == 0 ]] && [[ "$(cfg_get "$P.enabled")" == "true" ]]; then
  log "already enabled: nexus-agent-core"
else
  oc plugins enable nexus-agent-core || soft_exit "plugins enable nexus-agent-core failed"
  CHANGED=1
  log "enabled: nexus-agent-core"
fi

# 2. A missing account entry has no user switches to compare. Install those defaults
# in one validated CLI transaction instead of starting two CLI processes per switch.
batch_ops=()
IFS=',' read -r -a SWITCH_LIST <<<"$SWITCHES"
for key in "${SWITCH_LIST[@]}"; do
  key="${key//[[:space:]]/}"
  [[ -n "$key" ]] || continue
  [[ "$key" =~ ^[A-Za-z]+$ ]] || soft_exit "refusing odd switch name '$key'"
  if [[ "$batch_new_entry" == 1 ]]; then
    batch_ops+=("{\"path\":\"$P.config.$key\",\"value\":true}")
  else
    ensure "$P.config.$key" true true || soft_exit "config set $key failed"
  fi
done

# 3. The only provider that exists in this build is the fake one.
if [[ "$batch_new_entry" == 1 ]]; then
  batch_ops+=("{\"path\":\"$P.config.fakeProviderMode\",\"value\":\"ok\"}")
else
  ensure "$P.config.fakeProviderMode" ok '"ok"' --strict-json || soft_exit "config set fakeProviderMode failed"
fi

# 4. Append to tools.alsoAllow without losing or duplicating anything. `config get` prints the JSON array (or fails
# when the key is unset); node does the merge. Anything that is not a plain array of strings is left exactly as it is:
# this script only ever adds, it never rewrites what the user has.
CURRENT_FILE="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/nexus-preset-current.XXXXXX")" || soft_exit "mktemp failed"
MERGED_FILE="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/nexus-preset-merged.XXXXXX")" || soft_exit "mktemp failed"
trap '/bin/rm -f "$CURRENT_FILE" "$MERGED_FILE"' EXIT
"${CLI[@]}" config get tools.alsoAllow >"$CURRENT_FILE" 2>/dev/null || : >"$CURRENT_FILE"

"$NODE_BIN" -e '
const fs = require("node:fs");
const [currentFile, mergedFile, tools] = process.argv.slice(1);
const raw = fs.readFileSync(currentFile, "utf8");
let current = [];
const start = raw.indexOf("[");
const end = raw.lastIndexOf("]");
if (start !== -1 && end > start) {
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    process.exit(2); // present but unreadable: do not overwrite what the user has
  }
  // Fail closed on anything but a plain array of strings: dropping entries would silently delete user config.
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) process.exit(3);
  current = parsed;
} else if (raw.trim() !== "" && raw.trim() !== "null" && raw.trim() !== "undefined") {
  process.exit(2);
}
const merged = [...current];
for (const tool of tools.split(" ")) {
  if (tool && !merged.includes(tool)) merged.push(tool);
}
fs.writeFileSync(mergedFile, JSON.stringify(merged));
process.exit(merged.length === current.length ? 10 : 0);
' "$CURRENT_FILE" "$MERGED_FILE" "$NEXUS_TOOLS"
MERGE_STATUS=$?
case "$MERGE_STATUS" in
  0)
    if [[ "$batch_new_entry" == 1 ]]; then
      batch_ops+=("{\"path\":\"tools.alsoAllow\",\"value\":$(/bin/cat "$MERGED_FILE")}")
    else
      oc config set tools.alsoAllow "$(/bin/cat "$MERGED_FILE")" --strict-json || soft_exit "config set tools.alsoAllow failed"
      CHANGED=1
      log "Appended Nexus tools to tools.alsoAllow"
    fi
    ;;
  10) log "tools.alsoAllow already contains every Nexus tool" ;;
  *)
    # Keep going: the switches written above still need the restart below. Only the marker is withheld.
    log "WARN: tools.alsoAllow is not a plain array of strings (status $MERGE_STATUS); left it untouched"
    ALLOW_FAILED=1
    ;;
esac

# Commit the new entry's switches and merged tools through the config owner together.
if [[ "$batch_new_entry" == 1 ]]; then
  batch_json="$(IFS=,; printf '[%s]' "${batch_ops[*]}")"
  batch_start=$SECONDS
  oc config set --batch-json "$batch_json" || soft_exit "configuring Nexus switches failed"
  log "[install] phase=preset.nexusSwitches mode=batch count=${#batch_ops[@]} durationSec=$((SECONDS - batch_start))"
  CHANGED=1
fi

# One restart so the plugin loads with its switches, only if something was written. Best-effort: the gateway may not
# be installed yet (pkg postinstall) or the app may be about to start it, in which case it reads the new config anyway.
restart_gateway_if_changed

if [[ "${ALLOW_FAILED:-0}" == "1" ]]; then
  soft_exit "tools.alsoAllow could not be extended, so Nexus' tools stay hidden from agents until it is fixed"
fi

printf '%s' "$PRESET_VERSION" >"$MARKER" 2>/dev/null || log "WARN: could not write $MARKER (preset will re-run next launch)"
log "Nexus preset finished (config changed: $CHANGED)"
exit 0
