#!/bin/bash
set -euo pipefail

# Turn a plain OpenClaw.app (scripts/package-mac-app.sh's own output) into
# the distributable build: optionally bakes a default AI provider and a
# bundled Node.js runtime into it (see installer.env.example), re-signs,
# and produces both a plain dmg and a self-provisioning .pkg installer.
#
# The app bundle itself is left completely alone -- Contents/MacOS/OpenClaw
# is still the real, Swift-compiled GUI binary, exactly what
# package-mac-app.sh produced, launched normally by a double-click through
# Launch Services like any other Mac app. That part never changes.
#
# An earlier version of this script instead moved the real GUI binary aside
# and spliced in a compiled AppleScript applet as a new
# Contents/MacOS/OpenClaw, so that every double-click ran a dispatcher
# script first and, on a genuine first run, opened a visible Terminal
# window to run a whole separate shell-script installer before ever
# launching the real app. That fought macOS's own conventions badly enough
# to cause real, repeatable bugs: Gatekeeper's dedicated "Press Run to run
# this script or Quit to quit" prompt for script-based (AppleScript-applet)
# app bundles kept reappearing because quarantine on a manually-installed
# copy never got a chance to clear; the window's miniaturize button, the
# red close button's quit behavior, and the Dock icon's right-click "Quit"
# were all broken because a process forked directly from that script was
# never registered with Launch Services as a real running application; and
# the fast-path re-dispatch could itself fail and silently fall back to
# opening a full Terminal window on every single launch, not just the
# first. None of that exists anymore -- see the removed
# scripts/mac-installer-runtime.sh and scripts/mac-app-installer-dispatch.sh
# in git history if any of it is ever needed again.
#
# Silent Node/CLI/Gateway provisioning is back, but on a completely
# different, much better-trodden mechanism: this script now also builds a
# .pkg installer (scripts/mac-pkg-postinstall.sh) whose postinstall script
# runs once, as root, right after Installer.app copies OpenClaw.app into
# /Applications and before it is ever launched -- using the standard
# `launchctl asuser <uid> sudo -u <user>` pattern to act as the logged-in
# user. It installs the CLI (offline, from the Node tarball bundled below,
# when present), runs `openclaw onboard --non-interactive --install-daemon
# --mode local` (optionally pre-filling a default AI provider from
# installer.env), and marks the app's own onboarding as seen -- so a pkg
# install lands straight in chat with a working local Gateway, same as
# the old architecture intended, without ever touching the app bundle
# itself or Launch Services. Every step in there is independently
# best-effort: any failure just falls back to the app's own normal
# onboarding UI (see that script's own header comment). The dmg is still
# built too, unchanged, with no silent provisioning, for a plain manual
# drag-to-Applications install with no admin-password prompt.
#
# Usage:
#   scripts/build-mac-installer.sh [path/to/OpenClaw.app | path/to/OpenClaw-*.dmg]
#   (defaults to dist/OpenClaw.app, i.e. package-mac-app.sh's own output --
#   mutated in place; re-run package-mac-app.sh first for a clean, plain
#   build again)
#
# Env:
#   SIGN_IDENTITY          Explicit codesigning identity for the re-sign
#                          pass. Auto-detects (Developer ID Application >
#                          Apple Distribution > Apple Development) when
#                          unset -- same resolution order as
#                          scripts/codesign-mac-app.sh.
#   ALLOW_ADHOC_SIGNING=1  Fall back to ad-hoc ("-") signing when no real
#                          identity is found/configured. Required if this
#                          machine has no signing identity at all.
#   NOTARIZE=1              Submit the signed app and final signed pkg for
#                          notarization and staple their tickets (needs real,
#                          non-ad-hoc Application and Installer identities).
#                          See scripts/notarize-mac-artifact.sh for its
#                          NOTARYTOOL_* credential env vars. Given
#                          the entitlements caveat above, don't reach for
#                          this without first working through that. The zip
#                          and submission checkpoint are kept under
#                          dist/.notarization-recovery so a transient network
#                          failure can be recovered on the next run with
#                          RESUME_NOTARIZATION=1. SKIP_PKG=1 only notarizes the
#                          app.
#   RESUME_NOTARIZATION=1 Resume an unfinished NOTARIZE=1 submission from
#                          dist/.notarization-recovery without rebuilding the
#                          exact signed app. An existing submission ID is
#                          reused without re-uploading.
#   SKIP_DMG=1             Skip the styled dmg (the pkg is still built).
#   SKIP_PKG=1             Skip the .pkg installer (the dmg is still built).
#   SKIP_NODE_BUNDLE=1     Don't bundle a Node tarball into the app --
#                          scripts/mac-pkg-postinstall.sh (and manual
#                          install-cli.sh runs) fall back to downloading
#                          Node from nodejs.org at install time instead.
#   OPENCLAW_NODE_VERSION   Node version to bundle/install (default: the
#                          same 24.22.1 default scripts/install-cli.sh uses).
#   SKIP_CLI_BUNDLE=1      Don't bundle this checkout's OpenClaw CLI package --
#                          installs then fetch openclaw from the npm registry
#                          (install-cli.sh --version latest) as before, and
#                          CLI-side changes made in this repo (e.g. onboard
#                          --custom-as-backup, used by the llama.cpp fallback)
#                          are NOT available to the installed CLI.
#   OPENCLAW_LITELLM_VERSION  Exact litellm[proxy] version for the optional
#                          LiteLLM smart router (also read from installer.env;
#                          required when OPENCLAW_INSTALLER_ENABLE_LITELLM=1).
#   OPENCLAW_UV_VERSION     Exact uv release bundled to install it (same).
#   OPENCLAW_LITELLM_PYTHON Python version for that environment (default 3.12).
#   SKIP_LLAMA_BUNDLE=1    Don't bundle a llama.cpp llama-server binary into
#                          the app -- the local-model fallback (see
#                          OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL in
#                          installer.env.example) is then skipped entirely at
#                          install/first-launch time, since there is no
#                          bundled server to run it with.
#   OPENCLAW_LLAMA_VERSION  llama.cpp release tag to bundle (e.g. "b11149"; also
#                          read from installer.env when not set here), or
#                          "latest" (default) to resolve the newest GitHub
#                          release at build time. Pin an exact tag for
#                          reproducible builds.
#   OPENCLAW_INSTALLER_DEFAULT_MODEL=0|1   Bake (1, required) or skip (0) the default online model.
#   OPENCLAW_INSTALLER_LLAMA=0|1           Bundle (1, required) or skip (0) the llama.cpp local fallback.
#   OPENCLAW_INSTALLER_LITELLM=0|1         Bundle (1) or skip (0) the LiteLLM smart router.
#                          All three: also readable from installer.env (environment wins); unset keeps the
#                          previous behaviour. Details in the "Build switches" block below. The Gateway
#                          LaunchAgent and the non-interactive onboarding are not affected by any of them.
#   OPENCLAW_INSTALLER_NEXUS_PRESET=1  Ship the bundled Nexus Agent Core plugin switched on (see installer.env.example).
#   BUILD_ZIP=1            Also produce a .zip (known to occasionally trip
#                          Gatekeeper's "damaged" check after transfer on
#                          some Macs -- prefer the dmg; see the note below).
#   DMG_VOLUME_NAME / DMG_WINDOW_BOUNDS / DMG_ICON_SIZE / DMG_APP_POS /
#   DMG_APPS_POS           Forwarded to scripts/create-dmg.sh (its defaults
#                          already match this installer's original layout).
#
# Must run on real macOS (hdiutil/ditto/PlistBuddy/codesign -- all ship
# with the OS, no Xcode install required).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT_DIR/scripts/lib/mac-node-distribution-cache.sh"
source "$ROOT_DIR/scripts/lib/plistbuddy.sh"
source "$ROOT_DIR/scripts/lib/build-metadata.sh"
source "$ROOT_DIR/scripts/lib/askpepio-distribution.sh"

# macOS's system bash (3.2) drops into the "C" locale with no locale env at
# all (as a bare invocation can give it), and its byte classification there
# can misparse embedded non-ASCII text badly enough to corrupt a nearby
# $VAR expansion -- good general practice to force real UTF-8 regardless.
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

DIST_DIR="$ROOT_DIR/dist"
PRODUCT_FILE_NAME="${OPENCLAW_PRODUCT_FILE_NAME:-OpenClaw}"
PRODUCT_DISPLAY_NAME="${OPENCLAW_PRODUCT_DISPLAY_NAME:-OpenClaw}"
NOTARY_RECOVERY_DIR="$DIST_DIR/.notarization-recovery"
NOTARY_RECOVERY_HELPER="$ROOT_DIR/scripts/lib/mac-notarization-recovery.py"
NOTARIZE_ZIP="$NOTARY_RECOVERY_DIR/app.zip"
NOTARY_CHECKPOINT="$NOTARY_RECOVERY_DIR/app-submission.json"
NOTARIZE_PKG="$NOTARY_RECOVERY_DIR/installer.pkg"
PKG_NOTARY_CHECKPOINT="$NOTARY_RECOVERY_DIR/pkg-submission.json"
RESUME_NOTARIZATION="${RESUME_NOTARIZATION:-0}"
INPUT="${1:-$DIST_DIR/${PRODUCT_FILE_NAME}.app}"

case "$RESUME_NOTARIZATION" in
  0 | 1) ;;
  *) echo "ERROR: RESUME_NOTARIZATION must be 0 or 1." >&2; exit 1 ;;
esac
if [[ "$RESUME_NOTARIZATION" == "1" && "${NOTARIZE:-0}" != "1" ]]; then
  echo "ERROR: RESUME_NOTARIZATION=1 requires NOTARIZE=1." >&2
  exit 1
fi
if [[ "$RESUME_NOTARIZATION" == "0" && "${NOTARIZE:-0}" == "1" && -e "$NOTARY_RECOVERY_DIR" ]]; then
  if ! python3 "$NOTARY_RECOVERY_HELPER" retire-completed "$NOTARY_RECOVERY_DIR"; then
    echo "ERROR: An unfinished notarization checkpoint exists." >&2
    echo "       Re-run with NOTARIZE=1 RESUME_NOTARIZATION=1 to continue the same Apple submission." >&2
    exit 1
  fi
fi

select_identity() {
  local preferred
  local pattern
  for pattern in "Developer ID Application" "Apple Distribution" "Apple Development"; do
    preferred="$(security find-identity -p codesigning -v 2>/dev/null \
      | awk -F'"' -v p="$pattern" '$0 ~ p { print $2; exit }')"
    [[ -n "$preferred" ]] && { echo "$preferred"; return 0; }
  done
  preferred="$(security find-identity -p codesigning -v 2>/dev/null \
    | sed -n 's/.*"\(.*\)"/\1/p' | head -n1)"
  [[ -n "$preferred" ]] && { echo "$preferred"; return 0; }
  return 1
}

APP="$DIST_DIR/${PRODUCT_FILE_NAME}.app"
if [[ "$RESUME_NOTARIZATION" == "1" ]]; then
  [[ -f "$NOTARIZE_ZIP" && -f "$NOTARY_RECOVERY_DIR/manifest.json" ]] || {
    echo "ERROR: Notarization recovery is missing app.zip or manifest.json." >&2
    exit 1
  }
  command -v jq >/dev/null 2>&1 || { echo "ERROR: jq is required to resume notarization." >&2; exit 1; }
  RECOVERY_VERSION="$(jq -er '.version | select(type == "string")' "$NOTARY_RECOVERY_DIR/manifest.json")"
  RECOVERY_DATA="$(python3 "$NOTARY_RECOVERY_HELPER" verify "$NOTARY_RECOVERY_DIR" \
    "$(openclaw_resolve_git_commit "$ROOT_DIR")" "$RECOVERY_VERSION")"
  RECOVERY_APP_NAME="$(jq -r '.appName // "OpenClaw.app"' <<<"$RECOVERY_DATA")"
  [[ "$RECOVERY_APP_NAME" == "${PRODUCT_FILE_NAME}.app" ]] || {
    echo "ERROR: Recovery app '$RECOVERY_APP_NAME' does not match ${PRODUCT_FILE_NAME}.app." >&2
    exit 1
  }
  RECOVERY_APP_DIR="$(mktemp -d "$DIST_DIR/.notary-resume.XXXXXX")"
  trap 'rm -rf "$RECOVERY_APP_DIR"' EXIT
  ditto -x -k "$NOTARIZE_ZIP" "$RECOVERY_APP_DIR"
  RECOVERED_APP="$RECOVERY_APP_DIR/$RECOVERY_APP_NAME"
  [[ -x "$RECOVERED_APP/Contents/MacOS/OpenClaw" ]] || {
    echo "ERROR: Recovered app does not contain the OpenClaw executable." >&2
    exit 1
  }
  codesign --verify --deep --strict --verbose=2 "$RECOVERED_APP"
  RECOVERED_VERSION="$(plist_print_required "$RECOVERED_APP/Contents/Info.plist" CFBundleShortVersionString)"
  RECOVERED_BUILD="$(plist_print_required "$RECOVERED_APP/Contents/Info.plist" CFBundleVersion)"
  [[ "$RECOVERED_VERSION" == "$(jq -r .version <<<"$RECOVERY_DATA")" && "$RECOVERED_BUILD" == "$(jq -r .build <<<"$RECOVERY_DATA")" ]] || {
    echo "ERROR: Recovered app identity does not match its notarization manifest." >&2
    exit 1
  }
  rm -rf "$APP"
  mv "$RECOVERED_APP" "$APP"
  rmdir "$RECOVERY_APP_DIR"
  RECOVERY_APP_DIR=""
  trap - EXIT

  APP_BIN="$APP/Contents/MacOS/OpenClaw"
  APP_VERSION="$RECOVERED_VERSION"
  APP_BUILD="$RECOVERED_BUILD"
  IDENTITY="${SIGN_IDENTITY:-}"
  if [[ -z "$IDENTITY" ]] && ! IDENTITY="$(select_identity)"; then
    echo "ERROR: No signing identity found for the remaining installer artifacts." >&2
    exit 1
  fi
  if [[ "$IDENTITY" == "-" ]]; then
    echo "ERROR: RESUME_NOTARIZATION=1 cannot use ad-hoc signing." >&2
    exit 1
  fi
  echo "==> Resuming notarization for retained $APP (version $APP_VERSION)"
else
if [[ ! -e "$INPUT" ]]; then
  echo "ERROR: Not found: $INPUT" >&2
  echo "Usage: $0 [path/to/OpenClaw.app | path/to/OpenClaw-*.dmg]" >&2
  exit 1
fi

mkdir -p "$DIST_DIR"
VERIFY_LOCAL_SOURCE=0
if [[ "$INPUT" == "$APP" ]]; then
  VERIFY_LOCAL_SOURCE=1
fi

# ---------------------------------------------------------------------
# 1. Resolve the app to mutate. A .app is mutated in place (if it isn't
#    already at $APP, it's moved there first). A .dmg is mounted, its .app
#    extracted to $APP, then mounted image detached -- same as before.
# ---------------------------------------------------------------------
SRC_MOUNT=""
detach_src() { [[ -n "$SRC_MOUNT" ]] && hdiutil detach "$SRC_MOUNT" -quiet 2>/dev/null || true; }
trap detach_src EXIT

case "$INPUT" in
  *.app)
    if [[ "$(cd "$INPUT" && pwd)" != "$APP" ]]; then
      echo "==> Moving $INPUT to $APP"
      rm -rf "$APP"
      mv "$INPUT" "$APP"
    fi
    ;;
  *.dmg)
    echo "==> Mounting $INPUT"
    SRC_MOUNT="$(mktemp -d)"
    hdiutil attach "$INPUT" -mountpoint "$SRC_MOUNT" -nobrowse -quiet
    FOUND_APP="$(find "$SRC_MOUNT" -maxdepth 1 -iname '*.app' | head -1)"
    if [[ -z "$FOUND_APP" ]]; then
      echo "ERROR: No .app bundle found inside $INPUT" >&2
      exit 1
    fi
    echo "==> Found $FOUND_APP -- copying to $APP"
    rm -rf "$APP"
    ditto "$FOUND_APP" "$APP"
    ;;
  *)
    echo "ERROR: Input must be an .app bundle or a .dmg: $INPUT" >&2
    exit 1
    ;;
esac

if [[ ! -d "$APP" ]]; then
  echo "ERROR: Not a valid app bundle: $APP" >&2
  exit 1
fi

APP_BIN="$APP/Contents/MacOS/OpenClaw"
if [[ ! -x "$APP_BIN" ]]; then
  echo "ERROR: $APP_BIN not found or not executable -- not a valid OpenClaw.app build." >&2
  exit 1
fi

APP_VERSION="$(plist_print_required "$APP/Contents/Info.plist" CFBundleShortVersionString)"
echo "==> App: $APP (version $APP_VERSION)"

# The fast wrapper is allowed to reuse dist/OpenClaw.app, but it must never
# turn an app from an older checkout generation into a newly dated installer.
# That failure is especially deceptive: Installer.app succeeds while the GUI,
# bundled Control UI, and private Gateway runtime all remain stale.
if [[ "$VERIFY_LOCAL_SOURCE" == "1" ]]; then
  EXPECTED_SOURCE_COMMIT="$(openclaw_resolve_git_commit "$ROOT_DIR")"
  APP_SOURCE_COMMIT="$(plist_print_required "$APP/Contents/Info.plist" OpenClawGitCommit)"
  APP_RUNTIME_BUILD_ID="$(plist_print_required "$APP/Contents/Info.plist" OpenClawRuntimeBuildID)"
  APP_RUNTIME_BUILD_INFO="$APP/Contents/Resources/runtime/lib/node_modules/openclaw/dist/build-info.json"
  node "$ROOT_DIR/scripts/verify-mac-installer-source.mjs" \
    "$EXPECTED_SOURCE_COMMIT" \
    "$APP_SOURCE_COMMIT" \
    "$APP_RUNTIME_BUILD_ID" \
    "$APP_RUNTIME_BUILD_INFO"
fi

if codesign -dv "$APP_BIN" 2>&1 | grep -q '^Signature=adhoc$'; then
  echo "WARN: The build being transformed is only ad-hoc signed. Re-signing"
  echo "      below (ad-hoc or otherwise) doesn't change that this is a"
  echo "      dev/local build, not an Apple-notarized one -- Gatekeeper will"
  echo "      still need a right-click -> Open on first launch on any other Mac."
fi

# ---------------------------------------------------------------------
# 2. Bundle a Node.js runtime tarball (on by default): downloads, once,
# the official nodejs.org tarball for whichever CPU architecture(s) this
# app bundle actually contains, caches it under .artifacts/ for future
# builds, and copies it into Contents/Resources/node-runtime/. This is
# what lets the .pkg installer below provision Node completely offline
# via scripts/install-cli.sh's OPENCLAW_NODE_TARBALL support, instead of
# everyone's first run needing its own nodejs.org download. Skip with
# SKIP_NODE_BUNDLE=1 -- the app's onboarding UI and the pkg's postinstall
# script both still work fine without it, install-cli.sh just downloads
# Node itself at install time like it always did.
# ---------------------------------------------------------------------
NODE_VERSION_FOR_BUNDLE="$OPENCLAW_MAC_NODE_VERSION"
rm -rf "$APP/Contents/Resources/node-runtime"
if [[ "${SKIP_NODE_BUNDLE:-0}" == "1" ]]; then
  echo "==> SKIP_NODE_BUNDLE=1 -- not bundling a Node runtime; installs will fetch Node from nodejs.org"
else
  NODE_CACHE_DIR="$ROOT_DIR/.artifacts/mac-installer-node-cache"
  mkdir -p "$NODE_CACHE_DIR" "$APP/Contents/Resources/node-runtime"
  APP_ARCHS="$(lipo -archs "$APP_BIN" 2>/dev/null || uname -m)"
  echo "==> Bundling Node ${NODE_VERSION_FOR_BUNDLE} for: $APP_ARCHS"
  for arch in $APP_ARCHS; do
    case "$arch" in
      arm64 | x86_64)
        openclaw_cache_node_distribution "$NODE_CACHE_DIR" darwin "$arch"
        BUNDLED_NODE_TARBALL="node-v${NODE_VERSION_FOR_BUNDLE}-darwin-${arch}.tar.gz"
        cp "$OPENCLAW_CACHED_NODE_TARBALL" \
          "$APP/Contents/Resources/node-runtime/$BUNDLED_NODE_TARBALL"
        cp "${OPENCLAW_CACHED_NODE_TARBALL}.sha256" \
          "$APP/Contents/Resources/node-runtime/$BUNDLED_NODE_TARBALL.sha256"
        ;;
      *) echo "    (skipping unrecognized arch: $arch)" ;;
    esac
  done
fi

# ---------------------------------------------------------------------
# 2b. Bundle the local scripts/postinstall-bundled-plugins.mjs (interim
# workaround for a real, already-fixed bug: npm's own "postinstall"
# invocation of this script gets a *relative* argv[1], which can realpath
# to a different-looking string than this module's own absolute path on
# some macOS/APFS setups -- so isDirectPostinstallInvocation() silently
# returned false and .openclaw-lifecycle-pending was never removed, even
# though `npm install` itself reported success. The fix lives in this
# repo. Bundling this one file here, and having scripts/mac-pkg-postinstall.sh
# pass its path through install-cli.sh's OPENCLAW_POSTINSTALL_SCRIPT_OVERRIDE
# support, overwrites either the prepared app-runtime copy or an npm-installed
# copy with this fixed version and re-runs it before install-cli.sh checks
# whether the install actually completed. Safe to delete this step (and
# its Resources file, and the OPENCLAW_POSTINSTALL_SCRIPT_OVERRIDE support
# in install-cli.sh) once that release has shipped and had a chance to
# roll out.
# ---------------------------------------------------------------------
cp "$ROOT_DIR/scripts/postinstall-bundled-plugins.mjs" "$APP/Contents/Resources/postinstall-bundled-plugins-fixed.mjs"

# ---------------------------------------------------------------------
# 2c. Refresh Contents/Resources/install-cli.sh from this repo's current
# copy. scripts/package-mac-app.sh (the full JS+Swift build) is what
# normally puts install-cli.sh there -- but it's a plain shell script,
# untouched by that build's JS/Swift steps, so it's safe (and much
# faster) to also re-copy it here. Without this, iterating on
# install-cli.sh itself (like the OPENCLAW_POSTINSTALL_SCRIPT_OVERRIDE
# support above) would silently keep testing against whatever
# install-cli.sh happened to be baked in by the last full
# `pnpm mac:installer` run, even when only running the fast
# `pnpm mac:installer:wrap` path -- exactly the mismatch that first
# shipped the "2b" step above without actually being exercised.
# ---------------------------------------------------------------------
# install-cli.sh sources scripts/install-policy.sh; only the standalone build
# (scripts/build-installers.mjs) inlines it, so ship that one, never the raw
# source file (a raw copy fails with "./install-policy.sh: No such file").
STANDALONE_INSTALLERS_DIR="$(mktemp -d)"
node "$ROOT_DIR/scripts/build-installers.mjs" "$STANDALONE_INSTALLERS_DIR"
[[ -f "$STANDALONE_INSTALLERS_DIR/install-cli.sh" ]] || { echo "ERROR: standalone install-cli.sh was not generated" >&2; exit 1; }
cp "$STANDALONE_INSTALLERS_DIR/install-cli.sh" "$APP/Contents/Resources/install-cli.sh"
chmod 0644 "$APP/Contents/Resources/install-cli.sh"
rm -rf "$STANDALONE_INSTALLERS_DIR"
# Same reasoning for the llama.cpp fallback setup script: package-mac-app.sh
# copies it, so a `pnpm mac:installer:wrap`-only run would otherwise ship
# whatever copy the last full build left in the bundle.
cp "$ROOT_DIR/scripts/mac-llama-fallback-setup.sh" "$APP/Contents/Resources/mac-llama-fallback-setup.sh"
chmod 0644 "$APP/Contents/Resources/mac-llama-fallback-setup.sh"
# Keep the fast wrapper path aligned with the full app build for default-model
# credential provisioning as well.
cp "$ROOT_DIR/scripts/mac-default-provider-setup.sh" "$APP/Contents/Resources/mac-default-provider-setup.sh"
cp "$ROOT_DIR/src/askpepio/model-window.mts" "$APP/Contents/Resources/model-window.mts"
chmod 0755 "$APP/Contents/Resources/mac-default-provider-setup.sh"
# Nexus Agent Core preset (enables the bundled Nexus plugin; a no-op unless step 4 below bakes nexus-preset.env).
cp "$ROOT_DIR/scripts/mac-nexus-preset.sh" "$APP/Contents/Resources/mac-nexus-preset.sh"
chmod 0644 "$APP/Contents/Resources/mac-nexus-preset.sh"
cp "$ROOT_DIR/scripts/mac-preset-current.mjs" "$APP/Contents/Resources/mac-preset-current.mjs"
cp "$ROOT_DIR/scripts/mac-google-workspace-preset.sh" "$APP/Contents/Resources/mac-google-workspace-preset.sh"
chmod 0644 "$APP/Contents/Resources/mac-google-workspace-preset.sh"
cp "$ROOT_DIR/scripts/mac-outlook-mail-preset.sh" "$APP/Contents/Resources/mac-outlook-mail-preset.sh"
chmod 0644 "$APP/Contents/Resources/mac-outlook-mail-preset.sh"
cp "$ROOT_DIR/scripts/mac-nexus-profile-migrate.mjs" "$APP/Contents/Resources/mac-nexus-profile-migrate.mjs"
chmod 0644 "$APP/Contents/Resources/mac-nexus-profile-migrate.mjs"
# Hardware-tiered local AI orchestrator and the LiteLLM router setup it
# drives (mac-llama-fallback-setup.sh hands off to the orchestrator when it
# is present, so the app/pkg entry points stay unchanged).
for LOCAL_AI_SCRIPT in mac-local-ai-setup.sh mac-litellm-router-setup.sh; do
  cp "$ROOT_DIR/scripts/$LOCAL_AI_SCRIPT" "$APP/Contents/Resources/$LOCAL_AI_SCRIPT"
  chmod 0644 "$APP/Contents/Resources/$LOCAL_AI_SCRIPT"
done

# ---------------------------------------------------------------------
# 2d. Bundle this checkout's own OpenClaw CLI as an npm package (.tgz).
# install-cli.sh otherwise installs `openclaw@latest` from the npm
# registry, so any CLI-side change made in this repo (onboard
# --custom-as-backup for the llama.cpp fallback, fixes not yet published,
# ...) never reaches the installed CLI, and the CLI version drifts from the
# app's. With the package bundled, CLIInstaller.swift and
# mac-pkg-postinstall.sh point install-cli.sh at it via
# OPENCLAW_PACKAGE_TGZ -- same pattern as the Node tarball in step 2.
# The pkg also points install-cli.sh at the app runtime's complete package, so
# ordinary first installs and upgrades clone its already-resolved dependencies
# instead of contacting npm. The .tgz remains the immutable version/hash owner;
# npm is retained only as a fallback if that prepared package is unavailable or
# fails its Node smoke check.
#
# Packs with the repo's canonical package builder
# (scripts/package-openclaw-for-docker.mjs, which also bundles the
# @openclaw/ai workspace package and verifies the tarball) using
# --skip-build: dist/ was just built by package-mac-app.sh's `pnpm build`.
# Never let the packer rebuild here -- its build step wipes dist/, which is
# where dist/OpenClaw.app (the app this script is packaging) lives.
# When running this script alone (pnpm mac:installer:wrap), dist/ is
# whatever the last full build left behind.
# ---------------------------------------------------------------------
rm -rf "$APP/Contents/Resources/openclaw-cli"
if [[ "${SKIP_CLI_BUNDLE:-0}" == "1" ]]; then
  echo "==> SKIP_CLI_BUNDLE=1 -- not bundling a CLI package; installs will fetch openclaw from the npm registry"
else
  if [[ ! -f "$ROOT_DIR/dist/entry.js" ]]; then
    echo "ERROR: $ROOT_DIR/dist/entry.js is missing -- run the full pipeline (pnpm mac:installer) first, or set SKIP_CLI_BUNDLE=1" >&2
    exit 1
  fi
  # Finder drops .DS_Store (and ._* AppleDouble files on some volumes) into
  # any folder you open, e.g. dist/ when looking at dist/OpenClaw.app. npm
  # pack always leaves those out of the tarball, but the packer's dist
  # inventory walks dist/ itself and records them, so the tarball check then
  # fails with "Inventory references absent tar entry dist/.DS_Store".
  # Clear them first (outside .app bundles, which the package excludes).
  find "$ROOT_DIR/dist" -type f \( -name '.DS_Store' -o -name '._*' \) -not -path '*.app/*' -delete
  CLI_PACKAGE_VERSION="$(node -p "require(process.argv[1]).version" "$ROOT_DIR/package.json")"
  CLI_PACK_DIR="$ROOT_DIR/.artifacts/mac-installer-cli-package"
  rm -rf "$CLI_PACK_DIR"
  mkdir -p "$CLI_PACK_DIR"
  # npm pack writes temporary files to its cache even with --ignore-scripts.
  # Keep installer packaging independent of a root-owned or otherwise stale
  # user cache (common after an earlier sudo npm invocation).
  if [[ -z "${NPM_CONFIG_CACHE:-}" ]]; then
    export NPM_CONFIG_CACHE="$ROOT_DIR/.artifacts/mac-installer-npm-cache"
  fi
  mkdir -p "$NPM_CONFIG_CACHE"
  # This script's own outputs (dist/OpenClaw-<version>-Install.dmg/.pkg/.zip
  # from a previous run) also live in dist/, and the package's "files" list
  # only excludes dist/**/*.app -- so they were being packed into the CLI
  # tarball (observed: 70M -> 784M), and each rerun would pack an installer
  # that already contained the previous tarball. Park them outside dist/ while
  # packing and put them back afterwards (this run overwrites them later).
  DIST_STASH_DIR="$ROOT_DIR/.artifacts/mac-installer-dist-stash"
  rm -rf "$DIST_STASH_DIR"
  mkdir -p "$DIST_STASH_DIR"
  restore_dist_stash() {
    find "$DIST_STASH_DIR" -mindepth 1 -maxdepth 1 -exec mv -f {} "$ROOT_DIR/dist/" \; 2>/dev/null || true
  }
  trap 'restore_dist_stash; detach_src' EXIT
  find "$ROOT_DIR/dist" -maxdepth 1 -type f \( -name '*.dmg' -o -name '*.pkg' -o -name '*.zip' \) \
    -exec mv -f {} "$DIST_STASH_DIR/" \;
  echo "==> Packing this checkout's OpenClaw CLI ${CLI_PACKAGE_VERSION} (reusing dist/ from pnpm build)"
  CLI_TGZ="$(cd "$ROOT_DIR" && NPM_CONFIG_PREFER_OFFLINE="${NPM_CONFIG_PREFER_OFFLINE:-true}" node scripts/package-openclaw-for-docker.mjs \
    --skip-build \
    --pnpm-pack \
    --allow-unreleased-changelog \
    --output-dir "$CLI_PACK_DIR" \
    --output-name "openclaw-${CLI_PACKAGE_VERSION}.tgz" | tail -n 1)"
  restore_dist_stash
  trap detach_src EXIT
  if [[ -z "$CLI_TGZ" || ! -f "$CLI_TGZ" ]]; then
    echo "ERROR: CLI pack did not produce a tarball (got: '${CLI_TGZ}') -- see output above, or set SKIP_CLI_BUNDLE=1" >&2
    exit 1
  fi
  # A normal CLI package is well under 100M; anything this large means
  # something that is not part of the CLI leaked into dist/ and got packed.
  CLI_TGZ_KB="$(du -k "$CLI_TGZ" | cut -f1)"
  if (( CLI_TGZ_KB > 300 * 1024 )); then
    echo "ERROR: $(basename "$CLI_TGZ") is $((CLI_TGZ_KB / 1024))M -- unexpectedly large; list the biggest entries with:" >&2
    echo "       tar -tvzf '$CLI_TGZ' | sort -k3 -n | tail" >&2
    exit 1
  fi
  mkdir -p "$APP/Contents/Resources/openclaw-cli"
  cp "$CLI_TGZ" "$APP/Contents/Resources/openclaw-cli/"
  shasum -a 256 "$CLI_TGZ" | awk '{print $1}' \
    > "$APP/Contents/Resources/openclaw-cli/$(basename "$CLI_TGZ").sha256"
  prepared="$APP/Contents/Resources/runtime/lib/node_modules/openclaw"
  if [[ "$PRODUCT_FILE_NAME" == AskPepio && -f "$prepared/dist/build-info.json" && -f "$prepared/dist/control-ui/index.html" ]]; then
    cp "$ROOT_DIR/scripts/lib/mac-installer-ui.mjs" "$APP/Contents/Resources/openclaw-cli/"
    node "$ROOT_DIR/scripts/lib/mac-installer-ui.mjs" fingerprint "$prepared" > "$APP/Contents/Resources/openclaw-cli/gateway.sha256"
  fi
  echo "    Bundled $(basename "$CLI_TGZ") ($(du -h "$CLI_TGZ" | cut -f1))"
fi

# ---------------------------------------------------------------------
ENV_FILE="$ROOT_DIR/installer.env"
read_env_var() {
  [[ -f "$ENV_FILE" ]] || return 0
  # Optional installer.env keys are allowed to be absent. Keep grep's
  # no-match status from triggering the caller's set -e exit path.
  local raw
  raw="$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" | tail -n1 | cut -d'=' -f2- || true)"
  [[ -n "$raw" ]] || return 0
  # Parse the value the way a shell would. installer.env.example documents
  # several keys as "KEY=value   # what it means", and uncommenting such a
  # line verbatim is the expected way to set it -- so the trailing comment and
  # the padding before it must not end up in the baked value. A quoted value is
  # taken up to its closing quote (a '#' inside quotes is data); an unquoted one
  # ends at the first whitespace-preceded '#', which is also the shell's rule,
  # so a value that itself contains '#' (an API key, say) survives intact.
  raw="${raw#"${raw%%[![:space:]]*}"}"
  if [[ "$raw" == \"* ]]; then
    raw="${raw#\"}"
    raw="${raw%%\"*}"
  elif [[ "$raw" == \'* ]]; then
    raw="${raw#\'}"
    raw="${raw%%\'*}"
  else
    raw="${raw%%[[:space:]]#*}"
    raw="${raw%"${raw##*[![:space:]]}"}"
  fi
  printf '%s' "$raw"
}

# ---------------------------------------------------------------------
# Build switches for the three one-click features: the default (online) model, the llama.cpp local fallback and the
# LiteLLM smart router. Each is 0, 1 or unset, taken from the build environment or installer.env (environment wins):
#   OPENCLAW_INSTALLER_DEFAULT_MODEL  0: bake no default model (the gateway/daemon is still set up; the app's model
#                                       picker asks on first launch). 1: require the OPENCLAW_INSTALLER_DEFAULT_AI_*
#                                       values and fail the build without them. Unset: use them when present.
#   OPENCLAW_INSTALLER_LLAMA          0: no llama-server, no fallback model. 1: require
#                                       OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL (and not SKIP_LLAMA_BUNDLE=1). Unset:
#                                       bundle it when that model is configured.
#   OPENCLAW_INSTALLER_LITELLM        0: no LiteLLM router. 1: bundle it (needs the pinned OPENCLAW_LITELLM_VERSION /
#                                       OPENCLAW_UV_VERSION). Unset: legacy OPENCLAW_INSTALLER_ENABLE_LITELLM from
#                                       installer.env.
# Unset is NOT "on": it keeps the previous, configuration-driven behaviour (a feature is only on when its installer.env
# keys are filled in). Only 1 insists on a feature (the build fails if its keys are missing); only 0 forces it off.
# Unset everywhere = exactly the previous behaviour. None of them touches the Gateway LaunchAgent or the
# non-interactive onboarding in the pkg postinstall: those always run.
# ---------------------------------------------------------------------
installer_switch() {
  local value="${!1:-}"
  [[ -n "$value" ]] || value="$(read_env_var "$1")"
  case "$value" in
    0 | 1 | "") printf '%s' "$value" ;;
    *)
      echo "ERROR: $1 must be 0 or 1, got '$value'" >&2
      return 1
      ;;
  esac
}
DEFAULT_MODEL_SWITCH="$(installer_switch OPENCLAW_INSTALLER_DEFAULT_MODEL)" || exit 1
LLAMA_SWITCH="$(installer_switch OPENCLAW_INSTALLER_LLAMA)" || exit 1
LITELLM_SWITCH="$(installer_switch OPENCLAW_INSTALLER_LITELLM)" || exit 1
echo "==> One-click features: default model=${DEFAULT_MODEL_SWITCH:-auto} llama=${LLAMA_SWITCH:-auto} litellm=${LITELLM_SWITCH:-auto}"
ACCOUNTS_ORIGIN="$(read_env_var ASK_PEPIO_ACCOUNTS_BASE_URL)"
if [[ -n "$ACCOUNTS_ORIGIN" ]]; then
  if [[ -z "$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL)" ]]; then
    echo "ERROR: account login requires OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL" >&2
    exit 1
  fi
elif [[ "$DEFAULT_MODEL_SWITCH" == "1" ]] \
  && [[ -z "$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER)" \
    || -z "$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL)" \
    || -z "$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_MODEL)" ]]; then
  echo "ERROR: OPENCLAW_INSTALLER_DEFAULT_MODEL=1 needs OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER, OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL and OPENCLAW_INSTALLER_DEFAULT_AI_MODEL in $ENV_FILE" >&2
  exit 1
fi
if [[ "$LLAMA_SWITCH" == "1" && "${SKIP_LLAMA_BUNDLE:-0}" == "1" ]]; then
  echo "ERROR: OPENCLAW_INSTALLER_LLAMA=1 conflicts with SKIP_LLAMA_BUNDLE=1" >&2
  exit 1
fi
if [[ "$LITELLM_SWITCH" == "1" && ( "$LLAMA_SWITCH" == "0" || "$DEFAULT_MODEL_SWITCH" == "0" ) ]]; then
  echo "WARN: LiteLLM hybrid routing needs both the llama.cpp fallback and an online default model; with one of them switched off it will not activate." >&2
fi

# ---------------------------------------------------------------------
# 3. llama.cpp local-model fallback (optional): bundles the prebuilt
# `llama-server` release archive (the binary plus its dylibs) into
# the app per architecture, the same offline-friendly way step 2 bundles
# Node's .tar.gz -- unpacked at install time, not at build time. This is
# the binary only -- no GGUF model weights ship in the installer; those are fetched
# from HuggingFace at first launch (see AutoOnboardBootstrap.swift /
# mac-pkg-postinstall.sh) for whichever model
# OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL names, and only then is the local
# server started and registered as a *backup* (non-primary) model -- see
# --custom-as-backup on `openclaw onboard` (src/wizard/setup.model-auth.ts /
# src/commands/onboard-non-interactive/local/auth-choice.ts). The online
# default model configured in installer.env, if any, is unaffected and
# stays primary.
#
# Skipped entirely (no bundling, no download, no fallback at
# install/first-launch time) when installer.env has no
# OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL set, or with SKIP_LLAMA_BUNDLE=1.
# ---------------------------------------------------------------------
rm -rf "$APP/Contents/Resources/llama-runtime"
LLAMA_MODEL_FOR_BUNDLE="$(read_env_var OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL)"
if [[ "$LLAMA_SWITCH" == "1" && -z "$LLAMA_MODEL_FOR_BUNDLE" ]]; then
  echo "ERROR: OPENCLAW_INSTALLER_LLAMA=1 needs OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL in $ENV_FILE" >&2
  exit 1
fi
if [[ "$LLAMA_SWITCH" == "0" ]]; then
  LLAMA_MODEL_FOR_BUNDLE=""
  echo "==> OPENCLAW_INSTALLER_LLAMA=0 -- not bundling llama-server; no local-model fallback in this build"
elif [[ "${SKIP_LLAMA_BUNDLE:-0}" == "1" ]]; then
  echo "==> SKIP_LLAMA_BUNDLE=1 -- not bundling llama-server; the local-model fallback is disabled for this build"
elif [[ -z "$LLAMA_MODEL_FOR_BUNDLE" ]]; then
  echo "==> No OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL in $ENV_FILE -- skipping llama-server bundling (no fallback model configured)"
else
  # The environment wins; otherwise take the pin from installer.env (see
  # installer.env.example), so a pinned build needs no extra env var.
  if [[ -z "${OPENCLAW_LLAMA_VERSION:-}" ]]; then
    OPENCLAW_LLAMA_VERSION="$(read_env_var OPENCLAW_LLAMA_VERSION)"
  fi
  echo "==> llama.cpp release: ${OPENCLAW_LLAMA_VERSION:-latest}"
  LLAMA_CACHE_DIR="$ROOT_DIR/.artifacts/mac-installer-llama-cache"
  mkdir -p "$LLAMA_CACHE_DIR" "$APP/Contents/Resources/llama-runtime"
  APP_ARCHS="$(lipo -archs "$APP_BIN" 2>/dev/null || uname -m)"

  # llama.cpp publishes its macOS binaries on the rolling bNNNN nightly
  # releases (llama-bNNNN-bin-macos-<arch>.tar.gz; older ones used .zip).
  # Its occasional semver releases (e.g. v0.5.0) can be marked "Latest" on
  # GitHub while carrying NO binaries at all, so "latest" here means "the
  # newest release that actually has a macos-<arch> build", not GitHub's
  # /releases/latest. GITHUB_TOKEN, if set, avoids the API's anonymous rate
  # limit. Pin OPENCLAW_LLAMA_VERSION=bNNNN for reproducible (and, once
  # cached, offline) builds.
  llama_api_get() {
    local url="$1"
    local auth_header=()
    [[ -n "${GITHUB_TOKEN:-}" ]] && auth_header=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
    curl -fsSL --proto '=https' --tlsv1.2 --retry 2 \
      -H "Accept: application/vnd.github+json" \
      ${auth_header[@]+"${auth_header[@]}"} "$url"
  }

  # Prints "<tag>\t<asset url>\t<zip|tar.gz>" for the first matching release.
  resolve_llama_asset() {
    local mac_asset_arch="$1" requested="${OPENCLAW_LLAMA_VERSION:-latest}" api_url json
    if [[ "$requested" == "latest" ]]; then
      api_url="https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=50"
    else
      api_url="https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/${requested}"
    fi
    if ! json="$(llama_api_get "$api_url")"; then
      echo "ERROR: GitHub API request failed: $api_url" >&2
      echo "       (rate limited or offline? set GITHUB_TOKEN, or pin OPENCLAW_LLAMA_VERSION=bNNNN once it is cached)" >&2
      return 1
    fi
    printf '%s' "$json" | node -e '
      const arch = process.argv[1];
      let raw = "";
      process.stdin.on("data", (chunk) => { raw += chunk; });
      process.stdin.on("end", () => {
        const data = JSON.parse(raw);
        const releases = Array.isArray(data) ? data : [data];
        const pattern = new RegExp("bin-macos-" + arch + "\\.(zip|tar\\.gz)$");
        for (const release of releases) {
          if (!release || release.draft) continue;
          const asset = (release.assets || []).find((entry) => pattern.test(entry.name || ""));
          if (asset) {
            const ext = asset.name.endsWith(".zip") ? "zip" : "tar.gz";
            process.stdout.write(release.tag_name + "\t" + asset.browser_download_url + "\t" + ext + "\n");
            return;
          }
        }
        process.exit(3);
      });
    ' "$mac_asset_arch"
  }

  # Bundles the raw release archive itself (plus a sha256 sidecar), the same
  # way step 2 bundles Node's .tar.gz -- NOT extracted at build time, so no
  # loose Mach-O files land under this script's --deep re-sign pass.
  # scripts/mac-llama-fallback-setup.sh extracts it into ~/.openclaw/llama
  # on the target machine (AutoOnboardBootstrap.swift for the dmg,
  # mac-pkg-postinstall.sh for the pkg).
  fetch_llama_archive() {
    local arch="$1" mac_asset_arch requested resolved tag="" asset_url="" ext="" cache_file="" candidate
    local expected_sha actual_sha
    case "$arch" in
      arm64) mac_asset_arch="arm64" ;;
      x86_64) mac_asset_arch="x64" ;;
      *) return 0 ;;
    esac
    requested="${OPENCLAW_LLAMA_VERSION:-latest}"
    if [[ "$requested" != "latest" ]]; then
      for candidate in zip tar.gz; do
        if [[ -f "$LLAMA_CACHE_DIR/$requested/llama-macos-${mac_asset_arch}.${candidate}" ]]; then
          tag="$requested"
          ext="$candidate"
          cache_file="$LLAMA_CACHE_DIR/$requested/llama-macos-${mac_asset_arch}.${candidate}"
          break
        fi
      done
    fi
    if [[ -z "$cache_file" ]]; then
      echo "    Resolving llama.cpp ${requested} macos-${mac_asset_arch} release asset"
      if ! resolved="$(resolve_llama_asset "$mac_asset_arch")" || [[ -z "$resolved" ]]; then
        echo "ERROR: found no llama.cpp release with a macos-${mac_asset_arch} build (requested: ${requested})." >&2
        echo "       Releases: https://github.com/ggml-org/llama.cpp/releases" >&2
        echo "       Set OPENCLAW_LLAMA_VERSION to a bNNNN release that has one, or SKIP_LLAMA_BUNDLE=1." >&2
        exit 1
      fi
      IFS=$'\t' read -r tag asset_url ext <<<"$resolved"
      cache_file="$LLAMA_CACHE_DIR/$tag/llama-macos-${mac_asset_arch}.${ext}"
      if [[ ! -f "$cache_file" ]]; then
        mkdir -p "$LLAMA_CACHE_DIR/$tag"
        echo "    Downloading $(basename "$asset_url") (cached under .artifacts/ for future builds)"
        if ! curl -fSL --proto '=https' --tlsv1.2 --retry 3 -o "$cache_file.tmp" "$asset_url"; then
          rm -f "$cache_file.tmp"
          echo "ERROR: download failed: $asset_url" >&2
          exit 1
        fi
        mv "$cache_file.tmp" "$cache_file"
        shasum -a 256 "$cache_file" | awk '{print $1}' > "$cache_file.sha256"
      fi
    fi
    expected_sha="$(cat "$cache_file.sha256" 2>/dev/null || true)"
    actual_sha="$(shasum -a 256 "$cache_file" | awk '{print $1}')"
    if [[ -n "$expected_sha" && "$actual_sha" != "$expected_sha" ]]; then
      echo "ERROR: cached $cache_file sha256 mismatch -- delete it and retry" >&2
      exit 1
    fi
    [[ -f "$cache_file.sha256" ]] || echo "$actual_sha" > "$cache_file.sha256"
    cp "$cache_file" "$APP/Contents/Resources/llama-runtime/llama-macos-${mac_asset_arch}.${ext}"
    cp "$cache_file.sha256" "$APP/Contents/Resources/llama-runtime/llama-macos-${mac_asset_arch}.${ext}.sha256"
    echo "$tag" > "$APP/Contents/Resources/llama-runtime/release-tag.txt"
    echo "    Bundled llama.cpp $tag (llama-macos-${mac_asset_arch}.${ext}, $(du -h "$cache_file" | cut -f1))"
  }

  echo "==> Bundling llama-server for: $APP_ARCHS (fallback model: $LLAMA_MODEL_FOR_BUNDLE)"
  for arch in $APP_ARCHS; do
    case "$arch" in
      arm64 | x86_64) fetch_llama_archive "$arch" ;;
      *) echo "    (skipping unrecognized arch: $arch)" ;;
    esac
  done
fi

# ---------------------------------------------------------------------
# 3b. LiteLLM smart router (optional, OPENCLAW_INSTALLER_ENABLE_LITELLM=1 in
# installer.env): bundles the uv release archive plus a hash-locked
# requirements file for the pinned `litellm[proxy]` version. Nothing Python
# ships in the app itself; scripts/mac-litellm-router-setup.sh uses uv on the
# target Mac to fetch a managed Python and install exactly the locked,
# hash-verified packages into ~/.openclaw/litellm (only when the Mac's
# hardware calls for the hybrid local+cloud mode -- see
# scripts/mac-local-ai-setup.sh).
#
# The pin is mandatory and hashes are required at install time: LiteLLM's
# PyPI releases 1.82.7 and 1.82.8 were compromised in March 2026, so never
# resolve "latest" or install unhashed packages here.
# ---------------------------------------------------------------------
rm -rf "$APP/Contents/Resources/litellm-runtime"
LITELLM_ENABLED_FOR_BUNDLE="${LITELLM_SWITCH:-$(read_env_var OPENCLAW_INSTALLER_ENABLE_LITELLM)}"
if [[ "$LITELLM_ENABLED_FOR_BUNDLE" != "1" ]]; then
  echo "==> LiteLLM smart router not enabled (OPENCLAW_INSTALLER_LITELLM / OPENCLAW_INSTALLER_ENABLE_LITELLM != 1) -- skipping"
  LITELLM_ENABLED_FOR_BUNDLE=""
else
  LITELLM_VERSION_FOR_BUNDLE="${OPENCLAW_LITELLM_VERSION:-$(read_env_var OPENCLAW_LITELLM_VERSION)}"
  UV_VERSION_FOR_BUNDLE="${OPENCLAW_UV_VERSION:-$(read_env_var OPENCLAW_UV_VERSION)}"
  LITELLM_PYTHON_FOR_BUNDLE="${OPENCLAW_LITELLM_PYTHON:-$(read_env_var OPENCLAW_LITELLM_PYTHON)}"
  LITELLM_PYTHON_FOR_BUNDLE="${LITELLM_PYTHON_FOR_BUNDLE:-3.12}"
  if [[ ! "$LITELLM_VERSION_FOR_BUNDLE" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.]+)?$ ]]; then
    echo "ERROR: OPENCLAW_LITELLM_VERSION must be an exact version (e.g. 1.94.2), got '${LITELLM_VERSION_FOR_BUNDLE}'" >&2
    exit 1
  fi
  case "$LITELLM_VERSION_FOR_BUNDLE" in
    1.82.7 | 1.82.8)
      echo "ERROR: litellm $LITELLM_VERSION_FOR_BUNDLE is a known-compromised PyPI release -- pin a different version" >&2
      exit 1
      ;;
  esac
  if [[ ! "$UV_VERSION_FOR_BUNDLE" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "ERROR: OPENCLAW_UV_VERSION must be an exact uv release (e.g. 0.8.22), got '${UV_VERSION_FOR_BUNDLE}'" >&2
    exit 1
  fi
  UV_CACHE_ROOT="$ROOT_DIR/.artifacts/mac-installer-uv-cache/$UV_VERSION_FOR_BUNDLE"
  LITELLM_LOCK_CACHE="$ROOT_DIR/.artifacts/mac-installer-litellm-lock"
  LITELLM_RUNTIME_OUT="$APP/Contents/Resources/litellm-runtime"
  mkdir -p "$UV_CACHE_ROOT" "$LITELLM_LOCK_CACHE" "$LITELLM_RUNTIME_OUT"
  APP_ARCHS="$(lipo -archs "$APP_BIN" 2>/dev/null || uname -m)"
  HOST_UV=""

  fetch_uv_archive() { # $1 = uv target triple; prints the cached archive path
    local target="$1" archive="$UV_CACHE_ROOT/uv-$1.tar.gz" url expected actual
    url="https://github.com/astral-sh/uv/releases/download/${UV_VERSION_FOR_BUNDLE}/uv-${target}.tar.gz"
    if [[ ! -f "$archive" ]]; then
      echo "    Downloading uv ${UV_VERSION_FOR_BUNDLE} (${target})" >&2
      curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$archive.tmp" "$url" || { rm -f "$archive.tmp"; echo "ERROR: download failed: $url" >&2; return 1; }
      curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$archive.sha256.tmp" "$url.sha256" || { rm -f "$archive.tmp" "$archive.sha256.tmp"; echo "ERROR: download failed: $url.sha256" >&2; return 1; }
      expected="$(awk '{print $1}' "$archive.sha256.tmp")"
      actual="$(shasum -a 256 "$archive.tmp" | awk '{print $1}')"
      if [[ -z "$expected" || "$expected" != "$actual" ]]; then
        rm -f "$archive.tmp" "$archive.sha256.tmp"
        echo "ERROR: uv archive sha256 mismatch for $url" >&2
        return 1
      fi
      mv "$archive.tmp" "$archive"
      echo "$expected" > "$archive.sha256"
      rm -f "$archive.sha256.tmp"
    fi
    [[ "$(shasum -a 256 "$archive" | awk '{print $1}')" == "$(cat "$archive.sha256")" ]] \
      || { echo "ERROR: cached $archive sha256 mismatch -- delete it and retry" >&2; return 1; }
    echo "$archive"
  }

  # uv that can run on this build machine, used only to compile the lock.
  case "$(uname -m)" in
    arm64) HOST_UV_TARGET="aarch64-apple-darwin" ;;
    *) HOST_UV_TARGET="x86_64-apple-darwin" ;;
  esac
  HOST_UV_ARCHIVE="$(fetch_uv_archive "$HOST_UV_TARGET")" || exit 1
  HOST_UV_DIR="$UV_CACHE_ROOT/host-$HOST_UV_TARGET"
  if [[ ! -x "$HOST_UV_DIR/uv" ]]; then
    rm -rf "$HOST_UV_DIR" && mkdir -p "$HOST_UV_DIR"
    tar -xzf "$HOST_UV_ARCHIVE" -C "$HOST_UV_DIR" --strip-components=1
  fi
  HOST_UV="$HOST_UV_DIR/uv"

  echo "==> Bundling LiteLLM smart router runtime: litellm[proxy]==${LITELLM_VERSION_FOR_BUNDLE}, uv ${UV_VERSION_FOR_BUNDLE}, Python ${LITELLM_PYTHON_FOR_BUNDLE}, for: $APP_ARCHS"
  for arch in $APP_ARCHS; do
    case "$arch" in
      arm64) uv_target="aarch64-apple-darwin"; mac_arch="arm64" ;;
      x86_64) uv_target="x86_64-apple-darwin"; mac_arch="x64" ;;
      *) echo "    (skipping unrecognized arch: $arch)"; continue ;;
    esac
    uv_archive="$(fetch_uv_archive "$uv_target")" || exit 1
    cp "$uv_archive" "$LITELLM_RUNTIME_OUT/uv-macos-${mac_arch}.tar.gz"
    cp "$uv_archive.sha256" "$LITELLM_RUNTIME_OUT/uv-macos-${mac_arch}.tar.gz.sha256"
    lock_file="$LITELLM_LOCK_CACHE/litellm-${LITELLM_VERSION_FOR_BUNDLE}-py${LITELLM_PYTHON_FOR_BUNDLE}-${uv_target}.lock"
    if [[ ! -s "$lock_file" ]]; then
      echo "    Resolving hash-locked dependencies for ${uv_target}"
      printf 'litellm[proxy]==%s\n' "$LITELLM_VERSION_FOR_BUNDLE" > "$lock_file.in"
      if ! "$HOST_UV" pip compile --quiet --no-config --generate-hashes \
          --python-version "$LITELLM_PYTHON_FOR_BUNDLE" --python-platform "$uv_target" \
          --output-file "$lock_file.tmp" "$lock_file.in"; then
        rm -f "$lock_file.tmp"
        echo "ERROR: could not resolve litellm[proxy]==${LITELLM_VERSION_FOR_BUNDLE} for ${uv_target}" >&2
        exit 1
      fi
      mv "$lock_file.tmp" "$lock_file"
    fi
    cp "$lock_file" "$LITELLM_RUNTIME_OUT/requirements-macos-${mac_arch}.lock"
  done
  echo "$LITELLM_VERSION_FOR_BUNDLE" > "$LITELLM_RUNTIME_OUT/litellm-version.txt"
  echo "$LITELLM_PYTHON_FOR_BUNDLE" > "$LITELLM_RUNTIME_OUT/python-version.txt"
  echo "    Bundled LiteLLM runtime ($(du -sh "$LITELLM_RUNTIME_OUT" | cut -f1))"
fi

# ---------------------------------------------------------------------
# 4. Default AI provider (optional): if installer.env exists at the repo
# root, bake its OPENCLAW_INSTALLER_DEFAULT_AI_* (and
# OPENCLAW_INSTALLER_DEFAULT_LLAMA_MODEL) values into the app bundle
# as a plain resource file. These values ship in PLAINTEXT inside the
# bundle -- anyone who unzips/inspects Resources can read them. This is
# meant for a shared default backend, not a personal credential; do not
# bake in a personal API key you don't want handed to everyone who
# receives this build. See installer.env.example. No installer.env -> this
# step is skipped.
#
# scripts/mac-pkg-postinstall.sh reads this file at pkg-install time and
# passes it to `openclaw onboard --custom-base-url/--custom-model-id/...`,
# so the pkg installer lands straight in chat with a working model already
# configured. The dmg's plain app never reads this file -- someone who
# drags it to Applications by hand still goes through the normal onboarding
# model picker. AutoOnboardBootstrap.swift reads the same file for the dmg's
# own silent first-launch provisioning, including DEFAULT_LLAMA_MODEL below.
# ---------------------------------------------------------------------
# Writes the KEY=value lines of default-ai-provider.env to stdout, and NOTHING else: the file is `source`d by
# scripts/mac-pkg-postinstall.sh (no `set -e`) and parsed by AutoOnboardBootstrap.swift, so a log line in it would be
# executed as a command. Progress messages belong to the caller, outside the redirection; errors go to stderr.
# Uses DEFAULT_MODEL_SWITCH, LLAMA_MODEL_FOR_BUNDLE, LITELLM_ENABLED_FOR_BUNDLE and read_env_var.
emit_default_ai_provider_env() {
  if [[ -n "$ACCOUNTS_ORIGIN" ]]; then
    echo "DEFAULT_AI_PROVIDER=$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER)"
    echo "DEFAULT_AI_BASE_URL=$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL)"
    echo "DEFAULT_AI_MODEL="
    echo "DEFAULT_AI_API_KEY="
  elif [[ "$DEFAULT_MODEL_SWITCH" == "0" ]]; then
    # Empty values: the pkg postinstall then runs onboarding without a provider and the app's AutoOnboardBootstrap
    # skips default-model configuration; the gateway/daemon setup is unchanged.
    echo "DEFAULT_AI_PROVIDER="
    echo "DEFAULT_AI_BASE_URL="
    echo "DEFAULT_AI_MODEL="
    echo "DEFAULT_AI_API_KEY="
  else
    echo "DEFAULT_AI_PROVIDER=$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER)"
    echo "DEFAULT_AI_BASE_URL=$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL)"
    echo "DEFAULT_AI_MODEL=$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_MODEL)"
    echo "DEFAULT_AI_API_KEY=$(read_env_var OPENCLAW_INSTALLER_DEFAULT_AI_API_KEY)"
  fi
  echo "DEFAULT_LLAMA_MODEL=$LLAMA_MODEL_FOR_BUNDLE"
  if [[ "$LLAMA_SWITCH" == "0" ]]; then
    echo "DEFAULT_LLAMA_DISABLED=1"
  else
    echo "DEFAULT_LLAMA_DISABLED="
  fi
  # llama-server context size (tokens) for the local model; see
  # scripts/mac-llama-fallback-setup.sh. Empty -> model-native context.
  LLAMA_CTX_FOR_BUNDLE="$(read_env_var OPENCLAW_LLAMA_FALLBACK_CTX)"
  if [[ -n "$LLAMA_CTX_FOR_BUNDLE" && ! "$LLAMA_CTX_FOR_BUNDLE" =~ ^[0-9]+$ ]]; then
    echo "ERROR: OPENCLAW_LLAMA_FALLBACK_CTX must be a whole number of tokens, got '${LLAMA_CTX_FOR_BUNDLE}'" >&2
    exit 1
  fi
  echo "DEFAULT_LLAMA_CTX=$LLAMA_CTX_FOR_BUNDLE"
  # llama-server memory shaping for the local model; see
  # scripts/mac-llama-fallback-setup.sh. Empty -> that script's own defaults.
  # Validated here rather than at launch time so a typo fails the build
  # instead of silently dropping the flag on every user's machine.
  LLAMA_CACHE_RAM_FOR_BUNDLE="$(read_env_var OPENCLAW_LLAMA_FALLBACK_CACHE_RAM)"
  if [[ -n "$LLAMA_CACHE_RAM_FOR_BUNDLE" \
    && "$LLAMA_CACHE_RAM_FOR_BUNDLE" != "off" \
    && ! "$LLAMA_CACHE_RAM_FOR_BUNDLE" =~ ^[0-9]+$ ]]; then
    echo "ERROR: OPENCLAW_LLAMA_FALLBACK_CACHE_RAM must be MiB or 'off', got '${LLAMA_CACHE_RAM_FOR_BUNDLE}'" >&2
    exit 1
  fi
  echo "DEFAULT_LLAMA_CACHE_RAM=$LLAMA_CACHE_RAM_FOR_BUNDLE"
  LLAMA_KV_TYPE_FOR_BUNDLE="$(read_env_var OPENCLAW_LLAMA_FALLBACK_KV_TYPE)"
  if [[ -n "$LLAMA_KV_TYPE_FOR_BUNDLE" && ! "$LLAMA_KV_TYPE_FOR_BUNDLE" =~ ^[a-z0-9_]+$ ]]; then
    echo "ERROR: OPENCLAW_LLAMA_FALLBACK_KV_TYPE must be a cache type or 'off', got '${LLAMA_KV_TYPE_FOR_BUNDLE}'" >&2
    exit 1
  fi
  echo "DEFAULT_LLAMA_KV_TYPE=$LLAMA_KV_TYPE_FOR_BUNDLE"
  LLAMA_SLOTS_FOR_BUNDLE="$(read_env_var OPENCLAW_LLAMA_FALLBACK_SLOTS)"
  if [[ -n "$LLAMA_SLOTS_FOR_BUNDLE" \
    && "$LLAMA_SLOTS_FOR_BUNDLE" != "off" \
    && ! "$LLAMA_SLOTS_FOR_BUNDLE" =~ ^[0-9]+$ ]]; then
    echo "ERROR: OPENCLAW_LLAMA_FALLBACK_SLOTS must be a slot count or 'off', got '${LLAMA_SLOTS_FOR_BUNDLE}'" >&2
    exit 1
  fi
  echo "DEFAULT_LLAMA_SLOTS=$LLAMA_SLOTS_FOR_BUNDLE"
  # LiteLLM hybrid router (scripts/mac-local-ai-setup.sh,
  # scripts/mac-litellm-router-setup.sh): the switch, and optional per-tier
  # model pins (OpenClaw refs; unset tiers are chosen automatically).
  echo "DEFAULT_LITELLM_ENABLED=${LITELLM_ENABLED_FOR_BUNDLE:+1}"
  if [[ "$LITELLM_SWITCH" == "0" ]]; then
    echo "DEFAULT_LITELLM_DISABLED=1"
  else
    echo "DEFAULT_LITELLM_DISABLED="
  fi
  echo "DEFAULT_ROUTER_TIER_MEDIUM=$(read_env_var OPENCLAW_INSTALLER_ROUTER_TIER_MEDIUM)"
  echo "DEFAULT_ROUTER_TIER_COMPLEX=$(read_env_var OPENCLAW_INSTALLER_ROUTER_TIER_COMPLEX)"
  echo "DEFAULT_ROUTER_TIER_REASONING=$(read_env_var OPENCLAW_INSTALLER_ROUTER_TIER_REASONING)"
}

if [[ -f "$ENV_FILE" ]]; then
  echo "==> Baking default AI provider config from $ENV_FILE into the app (consumed by the pkg installer's postinstall script)"
  if [[ "$DEFAULT_MODEL_SWITCH" == "0" ]]; then
    echo "==> OPENCLAW_INSTALLER_DEFAULT_MODEL=0 -- no default model baked"
  fi
  emit_default_ai_provider_env > "$APP/Contents/Resources/default-ai-provider.env" || exit 1
else
  echo "==> No $ENV_FILE -- skipping default AI provider config"
fi

# Google Desktop OAuth application metadata. Desktop clients are public clients;
# their generated client secret cannot be confidential, so PKCE protects the
# authorization code. PKG postinstall and app first-launch setup project both
# values into plugin config so fresh and upgraded installs converge.
GMAIL_OAUTH_CLIENT_ID_FOR_BUNDLE="${ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID:-$(read_env_var ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID)}"
GMAIL_OAUTH_CLIENT_SECRET_FOR_BUNDLE="${ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET:-$(read_env_var ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET)}"
rm -f "$APP/Contents/Resources/google-workspace.env"
if [[ -n "$GMAIL_OAUTH_CLIENT_ID_FOR_BUNDLE" || -n "$GMAIL_OAUTH_CLIENT_SECRET_FOR_BUNDLE" ]]; then
  if [[ -z "$GMAIL_OAUTH_CLIENT_ID_FOR_BUNDLE" || -z "$GMAIL_OAUTH_CLIENT_SECRET_FOR_BUNDLE" ]]; then
    echo "ERROR: ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID and ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET must be configured together" >&2
    exit 1
  fi
  case "$GMAIL_OAUTH_CLIENT_ID_FOR_BUNDLE" in
    *.apps.googleusercontent.com) ;;
    *)
      echo "ERROR: ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID must be a Google OAuth client id ending in .apps.googleusercontent.com" >&2
      exit 1
      ;;
  esac
  {
    printf 'ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID=%s\n' "$GMAIL_OAUTH_CLIENT_ID_FOR_BUNDLE"
    printf 'ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET=%s\n' "$GMAIL_OAUTH_CLIENT_SECRET_FOR_BUNDLE"
  } > "$APP/Contents/Resources/google-workspace.env"
  echo "==> Baking Ask Pepio Google Workspace OAuth client metadata"
else
  echo "==> No ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID -- Google Workspace connections remain unavailable"
fi

# Public origin consumed by the AskPepio desktop account adapter.
if [[ -n "$ACCOUNTS_ORIGIN" ]]; then
  if ! [[ "$ACCOUNTS_ORIGIN" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]]; then
    echo "ERROR: ASK_PEPIO_ACCOUNTS_BASE_URL must be an HTTPS origin" >&2
    exit 1
  fi
  printf '%s\n' "$ACCOUNTS_ORIGIN" > "$APP/Contents/Resources/askpepio-accounts.url"
else
  rm -f "$APP/Contents/Resources/askpepio-accounts.url"
fi

# Microsoft desktop/public-client OAuth metadata. No client secret is embedded.
OUTLOOK_OAUTH_CLIENT_ID_FOR_BUNDLE="${ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID:-$(read_env_var ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID)}"
rm -f "$APP/Contents/Resources/outlook-mail.env"
if [[ -n "$OUTLOOK_OAUTH_CLIENT_ID_FOR_BUNDLE" ]]; then
  case "$OUTLOOK_OAUTH_CLIENT_ID_FOR_BUNDLE" in
    *[!A-Za-z0-9._-]*|'')
      echo "ERROR: ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID must be a Microsoft application client ID" >&2
      exit 1
      ;;
  esac
  printf 'ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID=%s\n' "$OUTLOOK_OAUTH_CLIENT_ID_FOR_BUNDLE" \
    > "$APP/Contents/Resources/outlook-mail.env"
  echo "==> Baking Ask Pepio Outlook OAuth client metadata"
else
  echo "==> No ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID -- Outlook Mail OAuth remains unavailable"
fi

# ---------------------------------------------------------------------
# 4b. Nexus Agent Core preset (optional): OPENCLAW_INSTALLER_NEXUS_PRESET=1, from installer.env or the build
# environment (the environment wins), bakes Contents/Resources/nexus-preset.env. scripts/mac-nexus-preset.sh
# (run by the pkg postinstall and by the app on launch) then enables the bundled Nexus plugin, turns on the
# feature switches, pins the fake provider and appends Nexus' tools to tools.alsoAllow, once per preset version.
# Without the flag nothing is baked and the plugin stays as shipped: off. Unlike the file above this carries no
# secrets. NEXUS_PRESET_VERSION: bump to make already-installed machines apply the preset again.
# OPENCLAW_INSTALLER_NEXUS_SWITCHES overrides the switch list (comma separated, letters only); unset = every switch below,
# including the personal file vault (vaultEnabled), goals (goalsEnabled) and evidence bytes (evidenceBlobsEnabled).
# Version 7 adds narrow RFC 2544 fake-IP compatibility for browser and web fetch. Existing explicit network-policy
# choices, Nexus switches and tools remain user-owned; only absent compatibility keys receive the new defaults.
# ---------------------------------------------------------------------
NEXUS_PRESET_FOR_BUNDLE="${OPENCLAW_INSTALLER_NEXUS_PRESET:-$(read_env_var OPENCLAW_INSTALLER_NEXUS_PRESET)}"
rm -f "$APP/Contents/Resources/nexus-preset.env"
/usr/libexec/PlistBuddy -c "Delete :OpenClawDefaultProfile" "$APP/Contents/Info.plist" >/dev/null 2>&1 || true
if [[ "$NEXUS_PRESET_FOR_BUNDLE" == "1" ]]; then
  NEXUS_SWITCHES_FOR_BUNDLE="${OPENCLAW_INSTALLER_NEXUS_SWITCHES:-$(read_env_var OPENCLAW_INSTALLER_NEXUS_SWITCHES)}"
  NEXUS_SWITCHES_FOR_BUNDLE="${NEXUS_SWITCHES_FOR_BUNDLE:-worksEnabled,decisionsEnabled,claimsEnabled,preferencesEnabled,watchersEnabled,vaultEnabled,goalsEnabled,evidenceBlobsEnabled}"
  if [[ ! "$NEXUS_SWITCHES_FOR_BUNDLE" =~ ^[A-Za-z]+(,[A-Za-z]+)*$ ]]; then
    echo "ERROR: OPENCLAW_INSTALLER_NEXUS_SWITCHES must be comma-separated switch names (letters only), got '${NEXUS_SWITCHES_FOR_BUNDLE}'" >&2
    exit 1
  fi
  echo "==> Baking the Nexus preset (switches: $NEXUS_SWITCHES_FOR_BUNDLE)"
  {
    echo "NEXUS_PRESET=1"
    echo "NEXUS_PRESET_VERSION=7"
    echo "NEXUS_PRESET_SWITCHES=$NEXUS_SWITCHES_FOR_BUNDLE"
  } > "$APP/Contents/Resources/nexus-preset.env"
  # A Nexus distribution must not attach to another OpenClaw-derived app's
  # default Gateway. The existing named-profile owner isolates state, service,
  # defaults, Keychain entries, app instance locks, and the derived port.
  /usr/libexec/PlistBuddy -c "Add :OpenClawDefaultProfile string nexus" "$APP/Contents/Info.plist"
else
  echo "==> OPENCLAW_INSTALLER_NEXUS_PRESET is not 1 -- Nexus stays off in this build"
fi

# ---------------------------------------------------------------------
# 5. Signing identity -- same auto-selection and ALLOW_ADHOC_SIGNING
# fallback as scripts/codesign-mac-app.sh. Installer mutations invalidate the
# package-mac-app.sh signature, so delegate the complete leaf-first re-sign to
# the shared signer rather than using a second, less capable --deep path here.
# That owner preserves per-binary entitlements, audits Team IDs, and retries
# transient Apple timestamp failures before sealing the enclosing app.
# ---------------------------------------------------------------------
IDENTITY="${SIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  if ! IDENTITY="$(select_identity)"; then
    if [[ "${ALLOW_ADHOC_SIGNING:-}" == "1" ]]; then
      echo "WARN: No signing identity found -- falling back to ad-hoc signing (-)."
      echo "      Gatekeeper will show \"cannot verify developer\" on first launch;"
      echo "      right-click -> Open once to get past it. TCC permissions also"
      echo "      won't persist across rebuilds (ad-hoc signature changes every build)."
      IDENTITY="-"
    else
      echo "ERROR: No signing identity found. Set SIGN_IDENTITY, or ALLOW_ADHOC_SIGNING=1 to ad-hoc sign." >&2
      exit 1
    fi
  fi
fi
echo "==> Re-signing $APP with: $IDENTITY"
# A reused app must not carry a beta capability into a notarized installer.
/usr/libexec/PlistBuddy -c "Delete :AskPepioUserLogs" "$APP/Contents/Info.plist" >/dev/null 2>&1 || true
if [[ "${NOTARIZE:-0}" != "1" || "$IDENTITY" == "-" ]]; then
  /usr/libexec/PlistBuddy -c "Add :AskPepioUserLogs bool true" "$APP/Contents/Info.plist"
elif /usr/libexec/PlistBuddy -c "Print :AskPepioUserLogs" "$APP/Contents/Info.plist" >/dev/null 2>&1; then
  echo "ERROR: Refusing to notarize an app with beta log uploads enabled." >&2
  exit 1
fi
SIGN_IDENTITY="$IDENTITY" "$ROOT_DIR/scripts/codesign-mac-app.sh" "$APP"

echo "==> Verifying signature (simulates Gatekeeper locally, before this leaves the build machine)"
codesign --verify --deep --strict --verbose=2 "$APP"
spctl --assess --type execute --verbose=2 "$APP" || echo "WARN: spctl assessment failed -- Gatekeeper will likely block this; investigate before distributing"

detach_src
trap - EXIT
fi

# ---------------------------------------------------------------------
# Notarization (NOTARIZE=1 only; needs a real, non-ad-hoc SIGN_IDENTITY).
# Reuses this repo's own scripts/notarize-mac-artifact.sh -- same
# NOTARYTOOL_* env vars it documents (NOTARYTOOL_PROFILE, or
# NOTARYTOOL_KEY+KEY_ID+ISSUER). See the entitlements caveat above before
# reaching for this.
#
# The retained zip is the exact signed app submitted to Apple. On failure the
# manifest and submission checkpoint remain intact; RESUME_NOTARIZATION=1
# restores that app without rebuilding it. When a submission ID was recorded,
# the helper continues that submission without re-uploading. A normal
# NOTARIZE=1 build refuses to overwrite unfinished recovery state.
# ---------------------------------------------------------------------
NOTARIZED=0
if [[ "${NOTARIZE:-0}" == "1" ]]; then
  if [[ "$IDENTITY" == "-" ]]; then
    echo "WARN: NOTARIZE=1 but signing is ad-hoc -- notarization requires a real Developer ID identity. Skipping."
  else
    if [[ "$RESUME_NOTARIZATION" == "0" ]]; then
      echo "==> Preparing signed app notarization checkpoint"
      mkdir "$NOTARY_RECOVERY_DIR"
      ditto -c -k --keepParent "$APP" "$NOTARIZE_ZIP"
      APP_BUILD="$(plist_print_required "$APP/Contents/Info.plist" CFBundleVersion)"
      python3 "$NOTARY_RECOVERY_HELPER" init "$NOTARY_RECOVERY_DIR" \
        "$(openclaw_resolve_git_commit "$ROOT_DIR")" "$APP_VERSION" "$APP_BUILD" 1 1 \
        "${PRODUCT_FILE_NAME}.app"
    else
      echo "==> Continuing retained Apple notarization submission"
    fi

    seal_notarization_recovery() {
      python3 "$NOTARY_RECOVERY_HELPER" seal "$NOTARY_RECOVERY_DIR"
    }
    trap seal_notarization_recovery EXIT
    NOTARIZE_EXIT=0
    STAPLE_APP_PATH="$APP" "$ROOT_DIR/scripts/notarize-mac-artifact.sh" \
      --submission-file "$NOTARY_CHECKPOINT" "$NOTARIZE_ZIP" || NOTARIZE_EXIT=$?
    seal_notarization_recovery || NOTARIZE_EXIT=1
    trap - EXIT
    if [[ "$NOTARIZE_EXIT" -ne 0 ]]; then
      exit "$NOTARIZE_EXIT"
    fi
    NOTARIZED=1
  fi
fi

gatekeeper_reminder() {
  if [[ "$NOTARIZED" == "1" ]]; then
    echo "Signed with a real identity and notarized: no Gatekeeper warning on double-click."
  elif [[ "$IDENTITY" != "-" ]]; then
    echo "Signed with a real identity but not notarized: Gatekeeper may still warn once."
  else
    echo "Ad-hoc signed: first double-click will need right-click -> Open once."
  fi
}

# ---------------------------------------------------------------------
# zip -- opt-in only. A real prior build's zip was flagged "damaged" by
# Gatekeeper after AirDrop to a second Mac while the equivalent dmg opened
# fine (suspected: signature verification of the many nested node_modules
# files not surviving a ditto zip/unzip round trip cleanly; root cause not
# conclusively pinned down). The dmg is the only format actually verified
# to distribute cleanly -- set BUILD_ZIP=1 only if a zip is specifically
# needed.
# ---------------------------------------------------------------------
ZIP_PATH=""
if [[ "${BUILD_ZIP:-0}" == "1" ]]; then
  ZIP_NAME="${PRODUCT_FILE_NAME}-${APP_VERSION}-Install.zip"
  ZIP_PATH="$DIST_DIR/$ZIP_NAME"
  echo "==> BUILD_ZIP=1 -- also building a zip ($ZIP_PATH); prefer the dmg below if both are available (see note above)"
  rm -f "$ZIP_PATH"
  ditto -c -k --keepParent "$APP" "$ZIP_PATH"
fi

# ---------------------------------------------------------------------
# .pkg installer (skip with SKIP_PKG=1): the artifact that actually gets
# Node/CLI/Gateway installed silently before first launch -- see this
# script's header comment and scripts/mac-pkg-postinstall.sh. Signed with
# a Developer ID Installer identity when one is available (a *different*
# identity type than the Developer ID Application one used to sign the
# app above -- security find-identity lists both separately); otherwise
# built unsigned for local, non-notarized builds. NOTARIZE=1 instead requires
# the Installer identity because Apple cannot accept an unsigned final pkg.
# ---------------------------------------------------------------------
OUT_PKG=""
PKG_NOTARIZED=0
if [[ "${SKIP_PKG:-0}" == "1" ]]; then
  echo "==> SKIP_PKG=1 -- not building the .pkg installer"
else
  select_installer_identity() {
    local preferred
    local pattern
    for pattern in "Developer ID Installer" "Mac Installer Distribution" "3rd Party Mac Developer Installer"; do
      preferred="$(security find-identity -v 2>/dev/null \
        | awk -F'"' -v p="$pattern" '$0 ~ p { print $2; exit }')"
      [[ -n "$preferred" ]] && { echo "$preferred"; return 0; }
    done
    return 1
  }

  OUT_PKG="$DIST_DIR/${PRODUCT_FILE_NAME}-${APP_VERSION}-Install.pkg"
  if [[ "${NOTARIZE:-0}" == "1" && "$IDENTITY" != "-" && "$RESUME_NOTARIZATION" == "1" && -f "$NOTARIZE_PKG" ]]; then
    echo "==> Continuing retained signed pkg notarization"
  else
    echo "==> Building .pkg installer (silent Node/CLI/Gateway provisioning)"
    PKG_BUNDLE_ID="$(plist_print_required "$APP/Contents/Info.plist" CFBundleIdentifier)"
    PKG_ROOT="$(mktemp -d)"
    PKG_SCRIPTS_DIR="$(mktemp -d)"
    ditto "$APP" "$PKG_ROOT/${PRODUCT_FILE_NAME}.app"
    codesign --verify --deep --strict --verbose=2 "$PKG_ROOT/${PRODUCT_FILE_NAME}.app"
    mkdir -p "$PKG_SCRIPTS_DIR/lib"
    if [[ "$PRODUCT_FILE_NAME" == "AskPepio" ]]; then
      install -m 0755 "$ROOT_DIR/scripts/mac-pkg-preinstall.sh" "$PKG_SCRIPTS_DIR/preinstall"
    fi
    cp "$ROOT_DIR/scripts/mac-pkg-postinstall.sh" "$PKG_SCRIPTS_DIR/postinstall"
    cp "$ROOT_DIR/scripts/lib/mac-installer-node-runtime.sh" "$PKG_SCRIPTS_DIR/lib/mac-installer-node-runtime.sh"
    cp "$ROOT_DIR/scripts/lib/mac-installer-reinstall.sh" "$PKG_SCRIPTS_DIR/lib/mac-installer-reinstall.sh"
    chmod 0755 "$PKG_SCRIPTS_DIR/postinstall"

  # A plain `pkgbuild --root` auto-derives a component plist that marks
  # OpenClaw.app "relocatable" -- installd then treats *any* path Launch
  # Services already has this bundle id registered at (a developer's own
  # dist/OpenClaw.app build output, say, if it was ever opened directly
  # from there) as the real install target, and silently updates that
  # copy in place instead of writing to --install-location. Installer.app
  # still reports success either way, but /Applications and
  # ~/.openclaw end up untouched -- this bit a real dev machine and isn't
  # fixable by clearing pkgutil receipts or lsregister state (or not
  # reliably: Spotlight's own mdfind index can keep reporting the old
  # path regardless). --component-plist below with BundleIsRelocatable
  # forced to false makes every install always land at
  # --install-location, ignoring whatever Launch Services thinks it
  # already knows. BundleIsVersionChecked=false is the companion fix for
  # a same-version reinstall otherwise being silently skipped because a
  # prior pkgutil receipt already matches.
    COMPONENT_PLIST="$(mktemp -t openclaw-pkg-component).plist"
    rm -f "$COMPONENT_PLIST"
    pkgbuild --analyze --root "$PKG_ROOT" "$COMPONENT_PLIST"
    plist_set_or_add_bool "$COMPONENT_PLIST" "0:BundleIsRelocatable" false
    plist_set_or_add_bool "$COMPONENT_PLIST" "0:BundleIsVersionChecked" false

    COMPONENT_PKG="$DIST_DIR/.${PRODUCT_FILE_NAME}-component.pkg"
    rm -f "$COMPONENT_PKG"
    # Use only codecs supported by the app's existing deployment target.
    PKG_MIN_OS="$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$APP/Contents/Info.plist" 2>/dev/null || true)"
    PKG_COMPRESSION=()
    if [[ "$PKG_MIN_OS" =~ ^[0-9]+(\.[0-9]+){1,2}$ ]]; then
      PKG_COMPRESSION=(--compression latest --min-os-version "$PKG_MIN_OS")
    fi
    PKG_PAYLOAD_START=$SECONDS
    pkgbuild --root "$PKG_ROOT" ${PKG_COMPRESSION[@]+"${PKG_COMPRESSION[@]}"} \
      --component-plist "$COMPONENT_PLIST" \
      --scripts "$PKG_SCRIPTS_DIR" \
      --identifier "${PKG_BUNDLE_ID}.installer" \
      --version "$APP_VERSION" \
      --install-location /Applications \
      "$COMPONENT_PKG"
    echo "[build] phase=pkg.payload durationSec=$((SECONDS - PKG_PAYLOAD_START)) minOS=${PKG_MIN_OS:-default} bytes=$(stat -f %z "$COMPONENT_PKG")"
    rm -f "$COMPONENT_PLIST"

  # Wrap the component package in a product archive so Installer.app shows the
  # branded product title (for example, "Install Ask Pepio" / "Installing Ask Pepio"). A bare component
  # package has no distribution, so Installer falls back to the .pkg file name
  # ("OpenClaw-<version>-Install"). Have Installer close the matching app before
  # replacing its bundle so the old client cannot restart Gateway during migration.
  # The postinstall script still owns the separate Gateway LaunchAgent.
  # Override with PKG_INSTALLER_TITLE=... if needed.
    PKG_INSTALLER_TITLE="${PKG_INSTALLER_TITLE:-$PRODUCT_DISPLAY_NAME}"
    echo "==> Installer UI product title: $PKG_INSTALLER_TITLE"
    PKG_DIST_WORK="$(mktemp -d)"
    cp "$COMPONENT_PKG" "$PKG_DIST_WORK/component.pkg"
    cat > "$PKG_DIST_WORK/distribution.xml" <<DISTXML
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>${PKG_INSTALLER_TITLE}</title>
    <options customize="never" rootVolumeOnly="true"/>
    <choices-outline>
        <line choice="default">
            <line choice="${PKG_BUNDLE_ID}.installer"/>
        </line>
    </choices-outline>
    <choice id="default"/>
    <choice id="${PKG_BUNDLE_ID}.installer" visible="false" title="${PKG_INSTALLER_TITLE}">
        <pkg-ref id="${PKG_BUNDLE_ID}.installer"/>
    </choice>
    <pkg-ref id="${PKG_BUNDLE_ID}.installer" version="${APP_VERSION}" onConclusion="none" auth="root">component.pkg</pkg-ref>
    <pkg-ref id="${PKG_BUNDLE_ID}.installer">
        <must-close>
            <app id="${PKG_BUNDLE_ID}"/>
        </must-close>
    </pkg-ref>
</installer-gui-script>
DISTXML
    PKG_PRODUCT="$DIST_DIR/.${PRODUCT_FILE_NAME}-product.pkg"
    rm -f "$PKG_PRODUCT"
    productbuild --distribution "$PKG_DIST_WORK/distribution.xml" \
      --package-path "$PKG_DIST_WORK" \
      "$PKG_PRODUCT"
    rm -rf "$PKG_DIST_WORK" "$COMPONENT_PKG"
    COMPONENT_PKG="$PKG_PRODUCT"

    rm -f "$OUT_PKG"
    if PKG_IDENTITY="$(select_installer_identity)"; then
      echo "==> Signing pkg with: $PKG_IDENTITY"
      productsign --sign "$PKG_IDENTITY" "$COMPONENT_PKG" "$OUT_PKG"
      rm -f "$COMPONENT_PKG"
    elif [[ "${NOTARIZE:-0}" == "1" && "$IDENTITY" != "-" ]]; then
      echo "ERROR: NOTARIZE=1 requires a Developer ID Installer identity for the final pkg." >&2
      exit 1
    else
      echo "WARN: No Developer ID Installer identity found -- building an unsigned pkg."
      echo "      It still installs fine locally; Gatekeeper will warn \"unidentified"
      echo "      developer\" the first time (right-click -> Open), same as an"
      echo "      ad-hoc-signed app. Set up a Developer ID Installer certificate and"
      echo "      re-run for a pkg that installs cleanly on other Macs."
      mv "$COMPONENT_PKG" "$OUT_PKG"
    fi
    rm -rf "$PKG_ROOT" "$PKG_SCRIPTS_DIR"

    if [[ "${NOTARIZE:-0}" == "1" && "$IDENTITY" != "-" ]]; then
      cp -p "$OUT_PKG" "$NOTARIZE_PKG"
      seal_notarization_recovery
    fi
  fi

  if [[ "${NOTARIZE:-0}" == "1" && "$IDENTITY" != "-" ]]; then
    echo "==> Notarizing final signed pkg"
    seal_notarization_recovery() {
      python3 "$NOTARY_RECOVERY_HELPER" seal "$NOTARY_RECOVERY_DIR"
    }
    trap seal_notarization_recovery EXIT
    PKG_NOTARIZE_EXIT=0
    "$ROOT_DIR/scripts/notarize-mac-artifact.sh" \
      --submission-file "$PKG_NOTARY_CHECKPOINT" "$NOTARIZE_PKG" || PKG_NOTARIZE_EXIT=$?
    seal_notarization_recovery || PKG_NOTARIZE_EXIT=1
    trap - EXIT
    if [[ "$PKG_NOTARIZE_EXIT" -ne 0 ]]; then
      exit "$PKG_NOTARIZE_EXIT"
    fi
    cp -p "$NOTARIZE_PKG" "$OUT_PKG"
    pkgutil --check-signature "$OUT_PKG"
    spctl --assess --type install --verbose=2 "$OUT_PKG"
    PKG_NOTARIZED=1
  fi

  echo "==> Final app signature verification after PKG packaging"
  codesign --verify --deep --strict --verbose=2 "$APP"
fi

if [[ "$NOTARIZED" == "1" ]]; then
  python3 "$NOTARY_RECOVERY_HELPER" complete "$NOTARY_RECOVERY_DIR"
fi

# ---------------------------------------------------------------------
# dmg (skip with SKIP_DMG=1): a plain, unmodified "OpenClaw.app + an
# Applications shortcut" -- same as any normal Mac app, no silent
# provisioning, no admin-password prompt to mount/drag-install it.
# ---------------------------------------------------------------------
OUT_DMG=""
if [[ "${SKIP_DMG:-0}" == "1" ]]; then
  echo "==> SKIP_DMG=1 -- not building the styled dmg"
else
  echo "==> Building styled dmg (scripts/create-dmg.sh)"
  export DMG_VOLUME_NAME="${DMG_VOLUME_NAME:-Install $PRODUCT_DISPLAY_NAME}"
  OUT_DMG="$DIST_DIR/${PRODUCT_FILE_NAME}-${APP_VERSION}-Install.dmg"
  "$ROOT_DIR/scripts/create-dmg.sh" "$APP" "$OUT_DMG"

  if [[ "$IDENTITY" != "-" ]]; then
    echo "==> Signing dmg"
    codesign --force --sign "$IDENTITY" --timestamp "$OUT_DMG"
  fi
fi

echo ""
echo "Done."
echo "  App: $APP"
[[ -n "$OUT_PKG" ]] && echo "  pkg (recommended -- installs Node/CLI/Gateway silently, lands in chat): $OUT_PKG"
[[ -n "$OUT_DMG" ]] && echo "  dmg (plain manual install, no admin password): $OUT_DMG"
[[ -n "$ZIP_PATH" ]] && echo "  zip: $ZIP_PATH"
echo ""
echo "The pkg installs ${PRODUCT_FILE_NAME}.app to /Applications and, right after, silently"
echo "installs Node/the CLI/the Gateway and marks onboarding as seen (see"
echo "scripts/mac-pkg-postinstall.sh) -- first launch should land straight in"
echo "chat. The dmg is exactly \"${PRODUCT_FILE_NAME}.app\" plus an Applications shortcut,"
echo "same as any normal Mac app, with no silent provisioning -- first-run"
echo "Node/CLI/Gateway setup there is handled by the app's own onboarding UI,"
echo "same as an official build."
echo ""
gatekeeper_reminder
