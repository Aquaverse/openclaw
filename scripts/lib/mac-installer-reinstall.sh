#!/bin/bash
# Sourced by postinstall before the runtime or migration recreates the profile.
# Only the authenticated app retires the saved resume command.
archive_deleted_profile_agent() {
  local label="$1" target="gui/$CONSOLE_UID/$1"
  local plist="$CONSOLE_HOME/Library/LaunchAgents/$1.plist"
  local wrapper="$PREFIX/service-env/$1-env-wrapper.sh" envfile="$PREFIX/service-env/$1.env"
  local runtime args live status backup loaded=0
  if live="$(/bin/launchctl print "$target" 2>&1)"; then
    loaded=1
  else
    status=$?
    [[ "$status" == 113 && "$live" == *"Could not find service \"$label\""* ]] || return 1
  fi
  [[ ! -L "$plist" ]] || return 1
  if [[ -f "$plist" ]]; then
    [[ "$(/usr/libexec/PlistBuddy -c 'Print :Label' "$plist")" == "$label" &&
       "$(/usr/libexec/PlistBuddy -c 'Print :WorkingDirectory' "$plist")" == "$PREFIX" ]] || return 1
    args="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments' "$plist" |
      /usr/bin/sed -e '1d' -e '$d' -e 's/^    //')" || return 1
  elif [[ "$loaded" == 0 ]]; then
    return 0
  fi

  # A job can survive deletion of the plist. Compare the effective command
  # with the on-disk command when both exist before stopping anything.
  if [[ "$loaded" == 1 ]]; then
    local current
    current="$(printf '%s\n' "$live" | /usr/bin/awk '
      /^\targuments = \{$/ { inArgs=1; next }
      /^\t\}$/ { inArgs=0 }
      inArgs { sub(/^\t\t/, ""); print }
    ')"
    [[ ! -f "$plist" || "$current" == "$args" ]] || return 1
    args="$current"
  fi
  [[ "$args" == /bin/sh$'\n'"$wrapper"$'\n'"$envfile"$'\n'* && "$args" != *'/../'* ]] || return 1
  runtime="$(printf '%s\n' "$args" | /usr/bin/sed -n '4p')"
  [[ "$runtime" == "$PREFIX/"* &&
     "${runtime#"$PREFIX"/}" =~ ^(tools/node(-v[^/]+)?/bin/node|runtime/(service|[^/]+/bin)/bun)$ ]] || return 1
  local entry
  entry="$(printf '%s\n' "$args" | /usr/bin/awk '$0 == "gateway" {print previous; exit} {previous=$0}')"
  [[ "$entry" == "$PREFIX/"* &&
     "${entry#"$PREFIX"/}" =~ ^(tools/node(-v[^/]+)?|runtime/[^/]+)/lib/node_modules/openclaw/(openclaw\.mjs|dist/(entry|index)\.(mjs|js))$ ]] || return 1
  if [[ "$loaded" == 1 ]]; then
    /bin/launchctl bootout "$target" || return 1
    log "[install] phase=gateway.orphan label=$label result=stopped"
  fi
  [[ -f "$plist" ]] || return 0
  # Move as the console user, outside LaunchAgents. Never delete the old definition.
  backup="$(run_as_console_user /usr/bin/mktemp -d "$CONSOLE_HOME/Library/AskPepio-Recovery.XXXXXX")" || return 1
  run_as_console_user /bin/mv "$plist" "$backup/" || return 1
  log "[install] phase=gateway.orphan label=$label result=archived"
}

PROFILE_START=$SECONDS
SKIP_LEGACY_IMPORT=0
PRESERVE_UNKNOWN_AGENT=0
PROFILE_LAYOUT=existing
if [[ ! -e "$PREFIX" && ! -L "$PREFIX" ]]; then
  PROFILE_LAYOUT=absent
  if run_as_console_user /usr/bin/defaults read "$APP_DEFAULTS_DOMAIN" gatewayNodeResumeCommand >/dev/null 2>&1; then
    PROFILE_LAYOUT=absent-with-resume
  fi
  # Do not re-import the untouched pre-brand migration source after a user
  # removed a previously initialized AskPepio workspace.
  if [[ "$PROFILE_LAYOUT" == absent-with-resume ]]; then
    SKIP_LEGACY_IMPORT=1
  elif [[ -s "$APP_PATH/Contents/Resources/askpepio-accounts.url" ]]; then
    case "$(run_as_console_user /usr/bin/defaults read "$APP_DEFAULTS_DOMAIN" openclaw.onboardingSeen 2>/dev/null || true)" in
      1|true|YES) SKIP_LEGACY_IMPORT=1 ;;
    esac
  fi
  if [[ "$APP_PROFILE" == nexus && "$PREFIX" == "$CONSOLE_HOME/.askpepio" &&
        -s "$APP_PATH/Contents/Resources/askpepio-accounts.url" &&
        "$(run_as_console_user /usr/bin/defaults read "$APP_DEFAULTS_DOMAIN" openclaw.connectionMode 2>/dev/null || true)" != remote ]]; then
    for label in "$GATEWAY_SERVICE_LABEL" "$LEGACY_GATEWAY_SERVICE_LABEL"; do
      if ! archive_deleted_profile_agent "$label"; then
        log "[install] phase=gateway.orphan label=$label result=preserved"
        # Do not let the ordinary upgrade path stop an unverified job by label.
        if [[ "$label" == "$GATEWAY_SERVICE_LABEL" ]]; then
          PRESERVE_UNKNOWN_AGENT=1
        fi
      fi
    done
  else
    PRESERVE_UNKNOWN_AGENT=1
  fi
fi
log "[install] phase=gateway.profile layout=$PROFILE_LAYOUT skipLegacyImport=$SKIP_LEGACY_IMPORT durationSec=$((SECONDS - PROFILE_START))"
