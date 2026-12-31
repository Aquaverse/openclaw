#!/bin/bash
# Sourced by build-mac-installer.sh. Keep the signed app and install hooks intact.
build_mac_installer_component() {
  # Use only codecs supported by the app's existing deployment target.
  local PKG_MIN_OS PKG_COUNTS
  PKG_MIN_OS="$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$APP/Contents/Info.plist" 2>/dev/null || true)"
  local -a PKG_COMPRESSION=()
  if [[ "$PKG_MIN_OS" =~ ^[0-9]+(\.[0-9]+){1,2}$ ]]; then
    PKG_COMPRESSION=(--compression latest --min-os-version "$PKG_MIN_OS")
  fi
  local PKG_PAYLOAD_START=$SECONDS
  pkgbuild --root "$PKG_ROOT" ${PKG_COMPRESSION[@]+"${PKG_COMPRESSION[@]}"} \
    --component-plist "$COMPONENT_PLIST" \
    --scripts "$PKG_SCRIPTS_DIR" \
    --identifier "${PKG_BUNDLE_ID}.installer" \
    --version "$APP_VERSION" \
    --install-location /Applications \
    "$COMPONENT_PKG"
  echo "[build] phase=pkg.payload durationSec=$((SECONDS - PKG_PAYLOAD_START)) minOS=${PKG_MIN_OS:-default} bytes=$(stat -f %z "$COMPONENT_PKG")"
  # Inspect the actual BOM (including AppleDouble entries), without unpacking
  # the payload or changing any signed content. Inventory is diagnostic only.
  if PKG_COUNTS="$(cd "$PKG_DIST_WORK" && /usr/bin/xar -xf component.pkg Bom &&
    /usr/bin/lsbom -s Bom | awk -F/ '
      $NF ~ /^\._/ { metadata++ }
      /\/Contents\/Resources\/runtime\// { runtime++ }
      END { printf "entries=%d metadata=%d runtimeEntries=%d", NR, metadata, runtime }
    ')"; then
    echo "[build] phase=pkg.inventory $PKG_COUNTS"
  else
    echo "[build] phase=pkg.inventory unavailable"
  fi
}
