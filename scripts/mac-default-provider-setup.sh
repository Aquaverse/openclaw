#!/bin/bash
set -euo pipefail

# Registers the provider/model and credential baked into a macOS installer.
# The model selected by installer onboarding is the installation default.
# Onboarding first resolves the physical provider identity from provider id and
# base URL, without receiving an API key. The credential is then written through
# the live auth owner. That owner reuses an ordinary profile bound to the
# resolved provider connection, so a repeated install replaces the key in place.
# An inactive setup-replacement binding is switched to the ordinary manual
# profile instead; preserving its setup marker would leave the new key unusable.
# `--check-auth-binding` is the shared read-only readiness probe used by both
# the pkg postinstall and the dmg first-launch bootstrap; it never writes state.
# Maintenance refreshes model capabilities. An installer can also pass the
# previously resolved model reference to select it without replacing credentials.

BUNDLED_ENTRYPOINT=""
OPENCLAW_BIN=""
PROFILE=""
PROVIDER_ID=""
BASE_URL=""
MODEL_ID=""
API_KEY_FILE=""
ACCOUNT_MODELS_FILE=""
DAEMON_MODE=""
CHECK_AUTH_BINDING=0
SYNC_PII_CAPABILITY=0
EXPECTED_MODEL_REF=""
RESOLVED_MODEL_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bundled-entrypoint)
      BUNDLED_ENTRYPOINT="$2"
      shift 2
      ;;
    --openclaw-bin)
      OPENCLAW_BIN="$2"
      shift 2
      ;;
    --profile)
      PROFILE="$2"
      shift 2
      ;;
    --provider-id)
      PROVIDER_ID="$2"
      shift 2
      ;;
    --base-url)
      BASE_URL="$2"
      shift 2
      ;;
    --model-id)
      MODEL_ID="$2"
      shift 2
      ;;
    --account-models-file)
      ACCOUNT_MODELS_FILE="$2"
      shift 2
      ;;
    --api-key-file)
      API_KEY_FILE="$2"
      shift 2
      ;;
    --install-daemon | --skip-daemon)
      DAEMON_MODE="$1"
      shift
      ;;
    --check-auth-binding)
      CHECK_AUTH_BINDING=1
      shift
      ;;
    --sync-pii-capability)
      SYNC_PII_CAPABILITY=1
      shift
      ;;
    --expected-model-ref)
      EXPECTED_MODEL_REF="$2"
      shift 2
      ;;
    --resolved-model-file)
      RESOLVED_MODEL_FILE="$2"
      shift 2
      ;;
    *)
      echo "ERROR: unknown default-provider setup option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -z "$OPENCLAW_BIN" || ! -x "$OPENCLAW_BIN" ]]; then
  echo "ERROR: --openclaw-bin must name an executable OpenClaw CLI" >&2
  exit 2
fi
CLI=("$OPENCLAW_BIN")
if [[ -n "$BUNDLED_ENTRYPOINT" ]]; then CLI+=("$BUNDLED_ENTRYPOINT"); fi
if [[ -n "$PROFILE" ]]; then
  CLI+=(--profile "$PROFILE")
fi

resolve_node_bin() {
  if [[ -n "$BUNDLED_ENTRYPOINT" ]]; then printf '%s\n' "$OPENCLAW_BIN"; return; fi
  local cli_prefix node_bin
  cli_prefix="$(cd "$(dirname "$OPENCLAW_BIN")/.." 2>/dev/null && /bin/pwd -P || true)"
  node_bin="$cli_prefix/tools/node/bin/node"
  if [[ ! -x "$node_bin" ]]; then
    node_bin="$(command -v node || true)"
  fi
  if [[ -z "$node_bin" || ! -x "$node_bin" ]]; then
    echo "ERROR: Node is required to update the bundled model capability" >&2
    return 1
  fi
  printf '%s\n' "$node_bin"
}

sync_pii_capability() {
  local providers_json node_bin changed_provider_models capability_provider_id updated_models_json
  providers_json="$("${CLI[@]}" config get models.providers --json)"
  node_bin="$(resolve_node_bin)"
  local window_module allowed_json="${ACCOUNT_ALLOWED_JSON:-}"
  window_module="$(dirname "$0")/model-window.mts"
  [[ -f "$window_module" ]] || window_module="$(dirname "$0")/../src/askpepio/model-window.mts"
  changed_provider_models="$(printf '%s' "$providers_json" | "$node_bin" --input-type=module -e '
import fs from "node:fs";
const providers = JSON.parse(fs.readFileSync(0, "utf8"));
const target = String(process.argv[1] || "").trim().replace(/\/+$/, "");
import { pathToFileURL } from "node:url";
const { managedModel, discoverManagedWindow, accountModelPicker } = await import(pathToFileURL(process.argv[3]).href);
const endpoint = (model, provider) => String(model.baseUrl || provider.baseUrl || "").trim().replace(/\/+$/, "");
// Merge the picker, model limits and capabilities in a single config commit.
const batch = [];
let catalog;
if (process.argv[4]) {
  catalog = JSON.parse(fs.readFileSync(process.argv[4], "utf8"));
  const ids = Array.isArray(catalog) ? catalog : catalog.models;
  const providerId = process.argv[5];
  const provider = providers[providerId];
  if (!provider || !Array.isArray(ids) || (ids[0] ?? "") !== process.argv[6] || ids.some(id => typeof id !== "string" || !id.trim())) {
    throw Error("Invalid account model catalog");
  }
  const entries = JSON.parse(process.argv[7]);
  batch.push({path: "agents.defaults.models", value: accountModelPicker(providerId, ids, entries)});
  if (!ids.length) {
    batch.push({path: "agents.defaults.model", value: {}});
    batch.push({path: "models.providers." + providerId + ".params.askpepioAccount", value: true});
  }
  const existing = new Map(provider.models.map(model => [model.id, model]));
  provider.models = ids.map(id => {
    const entry = existing.get(id) ?? {id, name:id};
    const limit = catalog.model_configurations?.[id]?.max_input_tokens;
    return Number.isSafeInteger(limit) && limit > 0 && (!entry.baseUrl || endpoint(entry, provider) === target)
      ? {...entry, contextWindow: limit} : entry;
  });
}
async function readManagedWindow() {
  const keyFile = process.argv[2];
  if (!keyFile || !Object.values(providers || {}).some(provider =>
    provider.models?.some(model => model.id === managedModel && endpoint(model, provider) === target))) {
    return;
  }
  if (catalog) {
    const limit = catalog.model_configurations?.[managedModel]?.max_input_tokens;
    return Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
  }
  const key = fs.readFileSync(keyFile, "utf8").trim();
  return discoverManagedWindow(target, key).catch(() => {
    console.error("Model window discovery unavailable; retaining existing limits.");
    return undefined;
  });
}
const reported = await readManagedWindow();
const changed = [];
for (const [providerId, provider] of Object.entries(providers || {})) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(providerId)) {
    throw new Error(`Invalid provider id: ${providerId}`);
  }
  const models = Array.isArray(provider.models) ? provider.models : [];
  const nextModels = models.map((model) => {
    const effective = endpoint(model, provider);
    const params = model.params && typeof model.params === "object" && !Array.isArray(model.params)
      ? { ...model.params }
      : {};
    if (effective === target) {
      params.supportsPiiReplace = true;
    } else {
      delete params.supportsPiiReplace;
    }
    const next = { ...model };
    if (effective === target && model.id === managedModel) {
      if (reported) next.contextWindow = reported;
    }
    if (Object.keys(params).length > 0) {
      next.params = params;
    } else {
      delete next.params;
    }
    return next;
  });
  if (catalog && (providerId === process.argv[5] || JSON.stringify(nextModels) !== JSON.stringify(models))) {
    batch.push({path: "models.providers." + providerId + ".models", value: nextModels});
  } else if (JSON.stringify(nextModels) !== JSON.stringify(models)) {
    changed.push(`${providerId}\t${JSON.stringify(nextModels)}`);
  }
}
process.stdout.write(catalog ? JSON.stringify(batch) : changed.join("\n"));
' "$BASE_URL" "$API_KEY_FILE" "$window_module" "$ACCOUNT_MODELS_FILE" "${EFFECTIVE_PROVIDER_ID:-}" "$MODEL_ID" "$allowed_json")"
  if [[ -n "$ACCOUNT_MODELS_FILE" ]]; then
    "${CLI[@]}" config set --batch-json "$changed_provider_models" --replace
    return
  fi
  while IFS=$'\t' read -r capability_provider_id updated_models_json; do
    [[ -z "$capability_provider_id" ]] && continue
    echo "Updating model capability metadata for provider $capability_provider_id..."
    "${CLI[@]}" config set "models.providers.${capability_provider_id}.models" \
      "$updated_models_json" --strict-json
  done <<< "$changed_provider_models"
}

if [[ "$CHECK_AUTH_BINDING" == "1" && "$SYNC_PII_CAPABILITY" == "1" ]]; then
  echo "ERROR: choose only one default-provider maintenance mode" >&2
  exit 2
fi

if [[ "$SYNC_PII_CAPABILITY" == "1" ]]; then
  if [[ -z "$BASE_URL" ]]; then
    echo "ERROR: --base-url is required when syncing the PII capability" >&2
    exit 2
  fi
  # Apply the package default even when optional capability sync must retry.
  if [[ -n "$EXPECTED_MODEL_REF" ]]; then
    "${CLI[@]}" models set "$EXPECTED_MODEL_REF"
  fi
  sync_pii_capability
  exit 0
fi

if [[ "$CHECK_AUTH_BINDING" == "1" ]]; then
  # The auth owner stores API-key profiles in the agent database; provider config
  # intentionally does not contain the key or a profile id. Use the one status
  # projection that exposes effective stored profiles for every provider.
  # This also avoids two extra CLI/config-worker startups during every pkg upgrade.
  STATUS_JSON="$("${CLI[@]}" models status --json --agent main)" || exit 1
  NODE_BIN="$(resolve_node_bin)" || exit 1
  printf '%s' "$STATUS_JSON" | "$NODE_BIN" -e '
const fs = require("node:fs");
const status = JSON.parse(fs.readFileSync(0, "utf8"));
const modelRef = process.argv[1] || status.resolvedDefault;
const provider = typeof modelRef === "string" ? modelRef.split("/", 1)[0] : "";
const providerStatus = status.auth?.oauth?.providers?.find((entry) => entry.provider === provider);
const profiles = providerStatus?.effectiveProfiles ?? [];
const routeIssue = !process.argv[1] && status.auth?.modelRouteIssues?.some(
  (entry) => entry.provider === provider && `${entry.provider}/${entry.model}` === modelRef,
);
if (
  !provider ||
  routeIssue ||
  !profiles.some(
    (profile) =>
      profile?.provider === provider && profile?.type === "api_key" && profile?.status === "static",
  )
) {
  process.exit(1);
}
' "$EXPECTED_MODEL_REF" || exit 1
  exit 0
fi

ONBOARD_MODEL_ID="$MODEL_ID"
if [[ -z "$MODEL_ID" && -n "$ACCOUNT_MODELS_FILE" && "$DAEMON_MODE" == "--skip-daemon" ]]; then
  # Custom onboarding requires an ID to resolve provider conflicts. Remove it
  # with the picker in the same batch, before binding the account credential.
  ONBOARD_MODEL_ID="no-default-models"
fi
if [[ -z "$BASE_URL" || -z "$ONBOARD_MODEL_ID" || -z "$DAEMON_MODE" ]]; then
  echo "ERROR: --base-url, --model-id and one daemon mode are required" >&2
  exit 2
fi
if [[ -n "$API_KEY_FILE" && ! -r "$API_KEY_FILE" ]]; then
  echo "ERROR: --api-key-file must name a readable file" >&2
  exit 2
fi
if [[ -n "$API_KEY_FILE" && -z "$PROVIDER_ID" && -z "$BUNDLED_ENTRYPOINT" ]]; then
  echo "ERROR: --provider-id is required when installing an API key" >&2
  exit 2
fi

ONBOARD_ARGS=(
  onboard --non-interactive --accept-risk --mode local "$DAEMON_MODE"
  --skip-health --skip-ui --skip-hooks --skip-channels --skip-search --skip-skills --skip-bootstrap
  --auth-choice custom-api-key
  --custom-base-url "$BASE_URL"
  --custom-model-id "$ONBOARD_MODEL_ID"
  --custom-compatibility openai
)
if [[ -n "$PROVIDER_ID" ]]; then
  ONBOARD_ARGS+=(--custom-provider-id "$PROVIDER_ID")
fi

stage_started=$SECONDS
OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL="$BASE_URL" "${CLI[@]}" "${ONBOARD_ARGS[@]}"
if [[ -n "$ACCOUNT_MODELS_FILE" ]]; then echo "account.onboard $((SECONDS - stage_started))"; fi
stage_started=$SECONDS

if [[ "$DAEMON_MODE" == "--install-daemon" ]]; then
  echo "Waiting for the installed Gateway before reconciling model settings..."
  GATEWAY_READY=0
  for ((ATTEMPT = 1; ATTEMPT <= 60; ATTEMPT++)); do
    if GATEWAY_ERROR="$("${CLI[@]}" gateway call status --json 2>&1 >/dev/null)"; then
      GATEWAY_READY=1
      break
    fi
    /bin/sleep 1
  done
  if [[ "$GATEWAY_READY" != "1" ]]; then
    echo "ERROR: Gateway did not become ready for default-provider reconciliation after $((ATTEMPT - 1)) attempts. Last status error: $GATEWAY_ERROR" >&2
    exit 1
  fi
fi

ACCOUNT_ALLOWED_JSON=""
if [[ -n "$ACCOUNT_MODELS_FILE" ]]; then
  # Read both projections from the same admitted profile and config revision.
  NODE_BIN="$(resolve_node_bin)"
  DEFAULTS="$("${CLI[@]}" config get agents.defaults --json | "$NODE_BIN" -e '
    const defaults = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const primary = defaults.model?.primary;
    if (typeof primary !== "string" || /[\r\n]/.test(primary) || !defaults.models ||
        typeof defaults.models !== "object" || Array.isArray(defaults.models)) process.exit(1);
    console.log(primary);
    console.log(JSON.stringify(defaults.models));
  ')"
  MODEL_REF="${DEFAULTS%%$'\n'*}"
  ACCOUNT_ALLOWED_JSON="${DEFAULTS#*$'\n'}"
else
  MODEL_REF="$("${CLI[@]}" config get agents.defaults.model.primary --json)"
fi
MODEL_REF="${MODEL_REF#\"}"
MODEL_REF="${MODEL_REF%\"}"
EFFECTIVE_PROVIDER_ID="${MODEL_REF%%/*}"
if [[ -z "$EFFECTIVE_PROVIDER_ID" || "$EFFECTIVE_PROVIDER_ID" == "$MODEL_REF" || "${MODEL_REF#*/}" != "$ONBOARD_MODEL_ID" ]]; then
  echo "ERROR: onboarding selected an unexpected bundled model" >&2
  exit 1
fi
if [[ -n "$RESOLVED_MODEL_FILE" ]]; then
  printf '%s\n' "${MODEL_ID:+$MODEL_REF}" > "$RESOLVED_MODEL_FILE"
fi

# Advertise the request contract without exposing the installer endpoint to UI clients.
# At install or upgrade, the capability follows the endpoint, including matching
# models the user configured under another provider id.
sync_pii_capability
if [[ -n "$ACCOUNT_MODELS_FILE" ]]; then echo "account.catalog $((SECONDS - stage_started))"; fi

if [[ -n "$API_KEY_FILE" ]]; then
  stage_started=$SECONDS
  ASKPEPIO_SYNC_ACCOUNT_PROVIDER="${ACCOUNT_MODELS_FILE:+$EFFECTIVE_PROVIDER_ID}" \
    "${CLI[@]}" models auth paste-api-key \
    --provider "$EFFECTIVE_PROVIDER_ID" \
    --agent main < "$API_KEY_FILE"
  if [[ -n "$ACCOUNT_MODELS_FILE" ]]; then echo "account.credential $((SECONDS - stage_started))"; fi
fi
