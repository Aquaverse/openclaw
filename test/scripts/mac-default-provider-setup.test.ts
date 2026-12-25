import { execFile, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../helpers/temp-dir.js";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
const setupScript = path.resolve("scripts/mac-default-provider-setup.sh");

function writeExecutable(file: string, source: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, source);
  chmodSync(file, 0o755);
}

function runSetup(root: string, cli: string, extraArgs: string[] = []) {
  const wrapper = path.join(root, "openclaw-with-provider-catalog");
  writeExecutable(
    wrapper,
    `#!/bin/bash
set -euo pipefail
if [[ "$*" == *"config get models.providers --json"* && ! -f "$FIXTURE_ROOT/catalog" ]]; then
  printf '{}'
  exit 0
fi
if [[ "$*" == *"config set models.providers."* ]]; then
  exit 0
fi
exec "$FIXTURE_CLI" "$@"
`,
  );
  return spawnSync(
    "/bin/bash",
    [
      setupScript,
      "--openclaw-bin",
      wrapper,
      "--provider-id",
      "vllm",
      "--base-url",
      "https://models.example.invalid/v1",
      "--model-id",
      "gpt-test",
      "--api-key-file",
      path.join(root, "key"),
      "--resolved-model-file",
      path.join(root, "resolved-model"),
      "--skip-daemon",
      ...extraArgs,
    ],
    { encoding: "utf8", env: { ...process.env, FIXTURE_ROOT: root, FIXTURE_CLI: cli } },
  );
}

describe.skipIf(process.platform === "win32")("mac default-provider setup", () => {
  it.each([false, true])(
    "syncs account credentials and replaces managed choices (empty=%s)",
    (empty) => {
      const root = tempDirs.make("account-provider-");
      const cli = path.join(root, "openclaw");
      const catalog = path.join(root, "catalog");
      writeFileSync(catalog, JSON.stringify({ models: empty ? [] : ["gpt-test", "second"] }));
      writeFileSync(path.join(root, "key"), "synthetic-key");
      writeExecutable(
        cli,
        `#!/bin/bash
set -eu
case "$*" in
  onboard*) while [[ "$1" != --custom-model-id ]]; do shift; done; echo "$2" > "$FIXTURE_ROOT/id" ;;
  "config get agents.defaults --json") echo '{"model":{"primary":"vllm/'"$(cat "$FIXTURE_ROOT/id")"'"},"models":{"other/model":{},"vllm/old":{}}}' ;;
  "config get models.providers --json") echo '{"vllm":{"baseUrl":"https://models.example.invalid/v1","models":[]}}' ;;
  "config set --batch-json "*) echo "$4" >> "$FIXTURE_ROOT/batch" ;;
  "models auth paste-api-key "*) test "$ASKPEPIO_SYNC_ACCOUNT_PROVIDER" = vllm && cat > "$FIXTURE_ROOT/synced" ;;
  *) exit 9 ;;
esac
`,
      );
      const result = runSetup(root, cli, [
        "--account-models-file",
        catalog,
        ...(empty ? ["--model-id", ""] : []),
      ]);
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(path.join(root, "synced"), "utf8")).toBe("synthetic-key");
      const batch = JSON.parse(readFileSync(path.join(root, "batch"), "utf8"));
      if (empty) {
        expect(readFileSync(path.join(root, "resolved-model"), "utf8").trim()).toBe("");
        expect(batch).toEqual([
          { path: "agents.defaults.models", value: { "other/model": {} } },
          { path: "agents.defaults.model", value: {} },
          { path: "models.providers.vllm.params.askpepioAccount", value: true },
          { path: "models.providers.vllm.models", value: [] },
        ]);
        return;
      }
      expect(batch).toMatchObject([
        {
          path: "agents.defaults.models",
          value: { "other/model": {}, "vllm/gpt-test": {}, "vllm/second": {} },
        },
        { path: "models.providers.vllm.models", value: [{ id: "gpt-test" }, { id: "second" }] },
      ]);
    },
  );

  it("selects the installer default over a previously selected provider", () => {
    const root = tempDirs.make("openclaw-default-provider-preserve-primary-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "replacement-installer-secret");
    writeFileSync(path.join(root, "default-model"), "openai-codex/gpt-5.3-codex");
    writeExecutable(
      cli,
      `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "$FIXTURE_ROOT/calls"
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  printf '"%s"\n' "$(cat "$FIXTURE_ROOT/default-model")"
  exit 0
fi
if [[ "$*" == *"onboard --non-interactive"* ]]; then
  printf '%s' "vllm/gpt-test" > "$FIXTURE_ROOT/default-model"
  exit 0
fi
if [[ "$*" == *"models set openai-codex/gpt-5.3-codex"* ]]; then
  printf '%s' "openai-codex/gpt-5.3-codex" > "$FIXTURE_ROOT/default-model"
  exit 0
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then
  [[ "$*" == *"--provider vllm --agent main"* ]]
  cat > "$FIXTURE_ROOT/profile-vllm-manual"
  exit 0
fi
exit 9
`,
    );

    const result = runSetup(root, cli, ["--profile", "installer-proof"]);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(root, "default-model"), "utf8")).toBe("vllm/gpt-test");
    expect(readFileSync(path.join(root, "profile-vllm-manual"), "utf8")).toBe(
      "replacement-installer-secret",
    );
  });

  it("checks the bundled provider binding independently of the selected default", () => {
    const root = tempDirs.make("openclaw-default-provider-binding-");
    const cli = path.join(root, "openclaw");
    writeExecutable(
      cli,
      `#!/bin/bash
if [[ "$*" == *"models status --json --agent main"* ]]; then
  if [[ "\${AUTH_STATUS:-1}" == "0" ]]; then
    printf '%s\n' '{"defaultModel":"openai-codex/gpt-5.3-codex","resolvedDefault":"openai-codex/gpt-5.3-codex","auth":{"modelRouteIssues":[],"oauth":{"providers":[{"provider":"vllm","effectiveProfiles":[{"profileId":"vllm:manual","provider":"vllm","type":"api_key","status":"static"}]}]}}}'
  elif [[ "\${AUTH_STATUS:-1}" == "2" ]]; then
    printf '%s\n' '{"defaultModel":"openai-codex/gpt-5.3-codex","resolvedDefault":"openai-codex/gpt-5.3-codex","auth":{"modelRouteIssues":[],"oauth":{"providers":[{"provider":"vllm","effectiveProfiles":[{"profileId":"vllm:manual","provider":"vllm","type":"api_key","status":"error"}]}]}}}'
  else
    printf '%s\n' '{"defaultModel":"openai-codex/gpt-5.3-codex","resolvedDefault":"openai-codex/gpt-5.3-codex","auth":{"modelRouteIssues":[],"oauth":{"providers":[{"provider":"vllm","effectiveProfiles":[]}]}}}'
  fi
  exit 0
fi
exit 9
`,
    );
    const run = (authStatus: number) =>
      spawnSync(
        "/bin/bash",
        [
          setupScript,
          "--openclaw-bin",
          cli,
          "--profile",
          "installer-proof",
          "--check-auth-binding",
          "--expected-model-ref",
          "vllm/gpt-test",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            FIXTURE_ROOT: root,
            AUTH_STATUS: String(authStatus),
          },
        },
      );

    const inactive = run(1);
    const incompatible = run(2);
    const active = run(0);

    expect(inactive.status, inactive.stderr).toBe(1);
    expect(incompatible.status, incompatible.stderr).toBe(1);
    expect(active.status, active.stderr).toBe(0);
  });

  it.each([
    { listing: 922000, group: undefined, expected: 922000 },
    { listing: undefined, group: 96000, expected: 96000 },
    { listing: undefined, group: undefined, expected: 128000 },
    { listing: undefined, group: undefined, expected: 128000, keyless: true },
  ])(
    "syncs endpoint capabilities with model limits $listing / $group",
    async ({ listing, group, expected, keyless }) => {
      const root = tempDirs.make("openclaw-default-provider-pii-sync-");
      const cli = path.join(root, "openclaw");
      const routes: string[] = [];
      const server = createServer((request, response) => {
        routes.push(request.url ?? "");
        if (request.headers.authorization !== "Bearer test-key") {
          response.writeHead(401).end();
          return;
        }
        const data =
          request.url === "/v1/models"
            ? [{ id: "gpt-6.1-sol", max_input_tokens: listing, max_tokens: 128000 }]
            : [{ model_group: "gpt-6.1-sol", max_input_tokens: group, max_output_tokens: 128000 }];
        response.end(JSON.stringify({ data }));
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject).listen(0, "127.0.0.1", resolve);
      });
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      writeFileSync(path.join(root, "key"), "test-key");
      try {
        writeFileSync(
          path.join(root, "providers.json"),
          JSON.stringify({
            vllm: {
              baseUrl: base + "/",
              models: [
                { id: "gpt-test", params: { temperature: 0.2 } },
                { id: "gpt-6.1-sol", contextWindow: 128000, maxTokens: 8192 },
              ],
            },
            other: {
              baseUrl: "https://other.example.invalid/v1",
              models: [
                {
                  id: "gpt-6.1-sol",
                  contextWindow: 128000,
                  params: { supportsPiiReplace: true, custom: "kept" },
                },
              ],
            },
          }),
        );
        writeExecutable(
          cli,
          `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "$FIXTURE_ROOT/calls"
if [[ "$*" == *"config get models.providers --json"* ]]; then
  cat "$FIXTURE_ROOT/providers.json"
  exit 0
fi
if [[ "$*" == *"config set models.providers.vllm.models"* ]]; then
  printf '%s' "$6" > "$FIXTURE_ROOT/vllm-models.json"
  exit 0
fi
if [[ "$*" == *"config set models.providers.other.models"* ]]; then
  printf '%s' "$6" > "$FIXTURE_ROOT/other-models.json"
  exit 0
fi
exit 9
`,
        );

        await promisify(execFile)(
          "/bin/bash",
          [
            setupScript,
            "--openclaw-bin",
            cli,
            "--profile",
            "installer-proof",
            "--base-url",
            base,
            ...(keyless ? [] : ["--api-key-file", path.join(root, "key")]),
            "--sync-pii-capability",
          ],
          { encoding: "utf8", env: { ...process.env, FIXTURE_ROOT: root } },
        );

        expect(routes).toEqual(
          keyless
            ? []
            : listing
              ? ["/v1/models"]
              : ["/v1/models", "/model_group/info?model_group=gpt-6.1-sol"],
        );
        expect(JSON.parse(readFileSync(path.join(root, "vllm-models.json"), "utf8"))).toEqual([
          {
            id: "gpt-test",
            params: { temperature: 0.2, supportsPiiReplace: true },
          },
          {
            id: "gpt-6.1-sol",
            contextWindow: expected,
            maxTokens: 8192,
            params: { supportsPiiReplace: true },
          },
        ]);
        expect(JSON.parse(readFileSync(path.join(root, "other-models.json"), "utf8"))).toEqual([
          { id: "gpt-6.1-sol", contextWindow: 128000, params: { custom: "kept" } },
        ]);
        const calls = readFileSync(path.join(root, "calls"), "utf8");
        expect(calls).not.toContain("onboard");
        expect(calls).not.toContain("models auth");
        expect(calls).not.toContain("models set");
      } finally {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
    },
  );

  it("overwrites one active profile from installer config across repeated installs", () => {
    const root = tempDirs.make("openclaw-default-provider-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeExecutable(
      cli,
      `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "$FIXTURE_ROOT/calls"
if [[ "$*" == *"onboard --non-interactive"* ]]; then
  [[ "$*" == *"--auth-choice custom-api-key"* ]]
  [[ "$*" != *"--custom-api-key"* ]]
  [[ -z "\${CUSTOM_API_KEY:-}" ]]
  printf '%s' "vllm/gpt-test" > "$FIXTURE_ROOT/default-model"
  exit 0
fi
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  if [[ ! -e "$FIXTURE_ROOT/default-model" ]]; then
    printf '%s\n' '{"ok":false,"error":{"type":"cli_error"}}'
    exit 1
  fi
  printf '%s\n' '"vllm/gpt-test"'
  exit 0
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then
  key="$(cat)"
  [[ "$*" == *"--provider vllm --agent main"* ]]
  [[ "$*" != *"--profile-id"* ]]
  printf '%s' "$key" > "$FIXTURE_ROOT/profile-vllm-manual"
  exit 0
fi
exit 9
`,
    );

    const first = runSetup(root, cli, ["--profile", "installer-proof"]);
    writeFileSync(path.join(root, "key"), "replacement-installer-secret");
    const second = runSetup(root, cli, ["--profile", "installer-proof"]);

    expect(first.status, first.stderr).toBe(0);
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(path.join(root, "default-model"), "utf8")).toBe("vllm/gpt-test");
    expect(readFileSync(path.join(root, "profile-vllm-manual"), "utf8")).toBe(
      "replacement-installer-secret",
    );
    expect(readdirSync(root).filter((name) => name.startsWith("profile-vllm"))).toEqual([
      "profile-vllm-manual",
    ]);
    const calls = readFileSync(path.join(root, "calls"), "utf8").trim().split("\n");
    expect(calls).toHaveLength(6);
    expect(calls.filter((call) => call.includes("onboard --non-interactive"))).toHaveLength(2);
    expect(
      calls.filter((call) => call.includes("config get agents.defaults.model.primary --json")),
    ).toHaveLength(2);
    expect(calls.filter((call) => call.includes("models auth paste-api-key"))).toHaveLength(2);
    expect(calls.filter((call) => call.includes("models auth order set"))).toHaveLength(0);
    expect(calls.every((call) => call.startsWith("--profile installer-proof "))).toBe(true);
    expect(calls.join("\n")).not.toContain("installer-secret");
    expect(calls.join("\n")).not.toContain("replacement-installer-secret");
    expect(calls.join("\n")).not.toContain("setup-");
    expect(readFileSync(path.join(root, "resolved-model"), "utf8")).toBe("vllm/gpt-test\n");
  });

  it("selects the bundled model when no default model exists", () => {
    const root = tempDirs.make("openclaw-default-provider-empty-primary-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeExecutable(
      cli,
      `#!/bin/bash
set -euo pipefail
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  [[ -f "$FIXTURE_ROOT/default-model" ]] || exit 1
  printf '"%s"\n' "$(cat "$FIXTURE_ROOT/default-model")"
  exit 0
fi
if [[ "$*" == *"onboard --non-interactive"* ]]; then
  printf '%s' "vllm/gpt-test" > "$FIXTURE_ROOT/default-model"
  exit 0
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then cat >/dev/null; exit 0; fi
exit 9
`,
    );

    const result = runSetup(root, cli);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(root, "default-model"), "utf8")).toBe("vllm/gpt-test");
  });

  it("selects the installer model over an older model from the same provider", () => {
    const root = tempDirs.make("openclaw-default-provider-advance-primary-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeFileSync(path.join(root, "default-model"), "vllm/gpt-old");
    writeExecutable(
      cli,
      `#!/bin/bash
set -euo pipefail
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  printf '"%s"\n' "$(cat "$FIXTURE_ROOT/default-model")"
  exit 0
fi
if [[ "$*" == *"onboard --non-interactive"* ]]; then
  printf '%s' "vllm/gpt-test" > "$FIXTURE_ROOT/default-model"
  exit 0
fi
if [[ "$*" == *"models set vllm/gpt-old"* ]]; then
  printf '%s' "vllm/gpt-old" > "$FIXTURE_ROOT/default-model"
  exit 0
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then cat >/dev/null; exit 0; fi
exit 9
`,
    );

    const result = runSetup(root, cli);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(root, "default-model"), "utf8")).toBe("vllm/gpt-test");
  });

  it("waits for the installed Gateway before publishing a repaired credential", () => {
    const root = tempDirs.make("openclaw-default-provider-gateway-wait-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeFileSync(path.join(root, "gateway-attempts"), "0");
    writeExecutable(
      cli,
      `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "$FIXTURE_ROOT/calls"
if [[ "$*" == *"onboard --non-interactive"* ]]; then
  [[ "$OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL" == "https://models.example.invalid/v1" ]]
  touch "$FIXTURE_ROOT/onboarded"
  exit 0
fi
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  if [[ -f "$FIXTURE_ROOT/onboarded" ]]; then
    [[ "$(cat "$FIXTURE_ROOT/gateway-attempts")" -ge 3 ]]
  fi
  printf '%s\n' '"vllm/gpt-test"'
  exit 0
fi
if [[ "$*" == *"gateway call status --json"* ]]; then
  attempts="$(cat "$FIXTURE_ROOT/gateway-attempts")"
  attempts="$((attempts + 1))"
  printf '%s' "$attempts" > "$FIXTURE_ROOT/gateway-attempts"
  [[ "$attempts" -ge 3 ]]
  exit $?
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then
  [[ "$(cat "$FIXTURE_ROOT/gateway-attempts")" -ge 3 ]]
  cat > "$FIXTURE_ROOT/published-key"
  exit 0
fi
exit 9
`,
    );

    const result = runSetup(root, cli, ["--install-daemon"]);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(root, "gateway-attempts"), "utf8")).toBe("3");
    expect(readFileSync(path.join(root, "published-key"), "utf8")).toBe("installer-secret");
  });

  it("stops when the live auth owner cannot save the credential", () => {
    const root = tempDirs.make("openclaw-default-provider-failure-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeExecutable(
      cli,
      `#!/bin/bash
printf '%s\n' "$*" >> "$FIXTURE_ROOT/calls"
if [[ "$*" == *"onboard --non-interactive"* ]]; then exit 0; fi
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  printf '%s\n' '"vllm/gpt-test"'
  exit 0
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then exit 17; fi
touch "$FIXTURE_ROOT/unexpected-command"
`,
    );

    const result = runSetup(root, cli);

    expect(result.status).toBe(17);
    expect(readFileSync(path.join(root, "calls"), "utf8")).toContain("models auth paste-api-key");
    expect(() => readFileSync(path.join(root, "unexpected-command"), "utf8")).toThrow();
  });

  it("stores the credential under the provider resolved from provider id and base URL", () => {
    const root = tempDirs.make("openclaw-default-provider-resolved-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeExecutable(
      cli,
      `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "$FIXTURE_ROOT/calls"
if [[ "$*" == *"onboard --non-interactive"* ]]; then exit 0; fi
if [[ "$*" == *"config get agents.defaults.model.primary --json"* ]]; then
  printf '%s\n' '"vllm-2/gpt-test"'
  exit 0
fi
if [[ "$*" == *"models auth paste-api-key"* ]]; then
  [[ "$*" == *"--provider vllm-2 --agent main"* ]]
  [[ "$*" != *"--profile-id"* ]]
  cat > "$FIXTURE_ROOT/profile-vllm-2-manual"
  exit 0
fi
exit 9
`,
    );

    const result = runSetup(root, cli);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(root, "profile-vllm-2-manual"), "utf8")).toBe("installer-secret");
  });

  it("rejects a key without a provider id before invoking the CLI", () => {
    const root = tempDirs.make("openclaw-default-provider-invalid-");
    const cli = path.join(root, "openclaw");
    writeFileSync(path.join(root, "key"), "installer-secret");
    writeExecutable(cli, `#!/bin/bash\ntouch "$FIXTURE_ROOT/invoked"\n`);

    const result = spawnSync(
      "/bin/bash",
      [
        setupScript,
        "--openclaw-bin",
        cli,
        "--base-url",
        "https://models.example.invalid/v1",
        "--model-id",
        "gpt-test",
        "--api-key-file",
        path.join(root, "key"),
        "--skip-daemon",
      ],
      { encoding: "utf8", env: { ...process.env, FIXTURE_ROOT: root } },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--provider-id is required");
    expect(() => readFileSync(path.join(root, "invoked"), "utf8")).toThrow();
  });
});
