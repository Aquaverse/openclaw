#!/bin/bash
set -euo pipefail

# Registers the provider/model and credential baked into a macOS installer.
# It initializes an empty default model, but preserves any model the user
# already selected.
# Onboarding first resolves the physical provider identity from provider id and
# base URL, without receiving an API key. The credential is then written through
# the live auth owner. That owner reuses an ordinary profile bound to the
# resolved provider connection, so a repeated install replaces the key in place.
# An inactive setup-replacement binding is switched to the ordinary manual
# profile instead; preserving its setup marker would leave the new key unusable.
# `--check-auth-binding` is the shared read-only readiness probe used by both
# the pkg postinstall and the dmg first-launch bootstrap; it never writes state.
# `--sync-pii-capability` only refreshes model catalog metadata for the baked
# endpoint. It does not onboard, touch credentials, or change the default model.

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
  changed_provider_models="$(printf '%s' "$providers_json" | "$node_bin" -e '
const fs = require("node:fs");
const providers = JSON.parse(fs.readFileSync(0, "utf8"));
const target = String(process.argv[1] || "").trim().replace(/\/+$/, "");
const changed = [];
for (const [providerId, provider] of Object.entries(providers || {})) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(providerId)) {
    throw new Error(`Invalid provider id: ${providerId}`);
  }
  const models = Array.isArray(provider.models) ? provider.models : [];
  const nextModels = models.map((model) => {
    const effective = String(model.baseUrl || provider.baseUrl || "").trim().replace(/\/+$/, "");
    const params = model.params && typeof model.params === "object" && !Array.isArray(model.params)
      ? { ...model.params }
      : {};
    if (effective === target) {
      params.supportsPiiReplace = true;
    } else {
      delete params.supportsPiiReplace;
    }
    const next = { ...model };
    if (Object.keys(params).length > 0) {
      next.params = params;
    } else {
      delete next.params;
    }
    return next;
  });
  if (JSON.stringify(nextModels) !== JSON.stringify(models)) {
    changed.push(`${providerId}\t${JSON.stringify(nextModels)}`);
  }
}
process.stdout.write(changed.join("\n"));
' "$BASE_URL")"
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

if [[ -z "$BASE_URL" || -z "$MODEL_ID" || -z "$DAEMON_MODE" ]]; then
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

if ! ORIGINAL_MODEL_REF="$("${CLI[@]}" config get agents.defaults.model.primary --json 2>/dev/null)"; then
  ORIGINAL_MODEL_REF=""
fi
ORIGINAL_MODEL_REF="${ORIGINAL_MODEL_REF#\"}"
ORIGINAL_MODEL_REF="${ORIGINAL_MODEL_REF%\"}"
[[ "$ORIGINAL_MODEL_REF" == "null" ]] && ORIGINAL_MODEL_REF=""

ONBOARD_ARGS=(
  onboard --non-interactive --accept-risk --mode local "$DAEMON_MODE"
  --skip-health --skip-ui --skip-hooks --skip-channels --skip-search --skip-skills --skip-bootstrap
  --auth-choice custom-api-key
  --custom-base-url "$BASE_URL"
  --custom-model-id "$MODEL_ID"
  --custom-compatibility openai
)
if [[ -n "$PROVIDER_ID" ]]; then
  ONBOARD_ARGS+=(--custom-provider-id "$PROVIDER_ID")
fi

OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL="$BASE_URL" "${CLI[@]}" "${ONBOARD_ARGS[@]}"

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

MODEL_REF="$("${CLI[@]}" config get agents.defaults.model.primary --json)"
MODEL_REF="${MODEL_REF#\"}"
MODEL_REF="${MODEL_REF%\"}"
EFFECTIVE_PROVIDER_ID="${MODEL_REF%%/*}"
if [[ -z "$EFFECTIVE_PROVIDER_ID" || "$EFFECTIVE_PROVIDER_ID" == "$MODEL_REF" || "${MODEL_REF#*/}" != "$MODEL_ID" ]]; then
  echo "ERROR: onboarding selected an unexpected bundled model" >&2
  exit 1
fi
if [[ -n "$RESOLVED_MODEL_FILE" ]]; then
  printf '%s\n' "$MODEL_REF" > "$RESOLVED_MODEL_FILE"
fi

# Custom-provider onboarding selects the provider it just registered. An
# installer is allowed to initialize an empty primary, but an upgrade must not
# replace a model the user selected. Restore that choice before credential work
# so even a later auth-owner failure cannot leave the bundled model selected.
if [[ -n "$ACCOUNT_MODELS_FILE" ]]; then
  # Onboarding registers the first model. Install the rest in the provider
  # catalog and in the model picker, retaining entries from other providers.
  NODE_BIN="$(resolve_node_bin)"
  DEFINITIONS="$("${CLI[@]}" config get "models.providers.$EFFECTIVE_PROVIDER_ID.models" --json)"
  ALLOWED="$("${CLI[@]}" config get agents.defaults.models --json)"
  BATCH="$("$NODE_BIN" -e '
const fs = require("node:fs");
const [file, provider, first, definitions, allowed] = process.argv.slice(1);
const ids = JSON.parse(fs.readFileSync(file, "utf8"));
if (!Array.isArray(ids) || ids[0] !== first || ids.some(id => typeof id !== "string" || !id.trim())) {
  throw Error("Invalid account model catalog");
}
const existing = new Map(JSON.parse(definitions).map(model => [model.id, model]));
const entries = JSON.parse(allowed);
const prefix = provider + "/";
const other = Object.entries(entries).filter(([ref]) => !ref.startsWith(prefix));
const picker = ids.map(id => [prefix + id, entries[prefix + id] ?? {}]);
process.stdout.write(JSON.stringify([
  {path: "models.providers." + provider + ".models", value: ids.map(id => existing.get(id) ?? {id, name:id})},
  {path: "agents.defaults.models", value: Object.fromEntries([...other, ...picker])},
]));
' "$ACCOUNT_MODELS_FILE" "$EFFECTIVE_PROVIDER_ID" "$MODEL_ID" "$DEFINITIONS" "$ALLOWED")"
  "${CLI[@]}" config set --batch-json "$BATCH" --replace
elif [[ -n "$ORIGINAL_MODEL_REF" && "$ORIGINAL_MODEL_REF" != "$MODEL_REF" ]]; then
  "${CLI[@]}" models set "$ORIGINAL_MODEL_REF"
fi

# Advertise the request contract without exposing the installer endpoint to UI clients.
# At install or upgrade, the capability follows the endpoint, including matching
# models the user configured under another provider id.
sync_pii_capability

if [[ -n "$API_KEY_FILE" ]]; then
  "${CLI[@]}" models auth paste-api-key \
    --provider "$EFFECTIVE_PROVIDER_ID" \
    --agent main < "$API_KEY_FILE"
fi
