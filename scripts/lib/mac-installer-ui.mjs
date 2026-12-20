// Compare prepared packages at build time. The full archive SHA remains the
// installation receipt. Only the console user can publish into their runtime.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const read = (file) => fs.readFileSync(file, "utf8").trim();
const info = (root) => JSON.parse(read(path.join(root, "dist/build-info.json")));

export function gatewayFingerprint(root) {
  const hash = createHash("sha256").update("askpepio-gateway-v1");
  function visit(dir) {
    for (const name of fs.readdirSync(path.join(root, dir)).toSorted()) {
      const relative = path.join(dir, name);
      if (relative === "dist/control-ui") {
        continue;
      }
      const file = path.join(root, relative);
      const stat = fs.lstatSync(file);
      hash.update(JSON.stringify([relative, stat.mode]));
      if (stat.isDirectory()) {
        visit(relative);
        continue;
      }
      if (stat.isSymbolicLink()) {
        hash.update(JSON.stringify(fs.readlinkSync(file)));
        continue;
      }
      if (!stat.isFile()) {
        throw new Error("Unexpected runtime entry");
      }
      let bytes = fs.readFileSync(file);
      if (relative === "dist/build-info.json") {
        const metadata = JSON.parse(bytes.toString());
        delete metadata.builtAt;
        delete metadata.commit;
        delete metadata.buildId;
        if (metadata.stagedOfficialPlugins) {
          delete metadata.stagedOfficialPlugins.commit;
        }
        bytes = Buffer.from(JSON.stringify(metadata));
      }
      hash.update(createHash("sha256").update(bytes).digest());
    }
  }
  visit("");
  return hash.digest("hex");
}

export function publishUI(root, prefix, expectedSHA) {
  const installed = fs.realpathSync(path.join(prefix, "tools/node/lib/node_modules/openclaw"));
  if (
    !installed.startsWith(path.join(fs.realpathSync(prefix), "tools/node-v")) ||
    read(path.join(prefix, ".bundled-cli-package.sha256")) !== expectedSHA ||
    !fs.existsSync(path.join(installed, "dist/entry.js"))
  ) {
    throw new Error("Unverified installed runtime");
  }
  const { buildId: previous, version } = info(installed);
  const { buildId: next, version: nextVersion } = info(root);
  if (
    version !== nextVersion ||
    ![previous, next].every((id) => typeof id === "string" && /^[\w.-]{1,96}$/.test(id))
  ) {
    throw new Error("Missing runtime identity");
  }
  const target = path.join(installed, "dist/control-ui");
  const source = path.join(root, "dist/control-ui");
  if (!fs.lstatSync(target).isDirectory() || !fs.lstatSync(source).isDirectory()) {
    throw new Error("Missing UI directory");
  }
  const tmp = fs.mkdtempSync(path.join(installed, "dist/.ui-install-"));
  const staged = path.join(tmp, "new"),
    old = path.join(tmp, "old");
  let keep = false;
  try {
    fs.cpSync(source, staged, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (file) => {
        if (fs.lstatSync(file).isSymbolicLink()) {
          throw new Error("Unexpected UI link");
        }
        return true;
      },
    });
    const index = path.join(staged, "index.html");
    const html = read(index);
    if (!html.includes('data-openclaw-control-ui-build-id="' + next + "-")) {
      throw new Error("UI build mismatch");
    }
    // Keep the live service identity, but retain the NEW public asset digest.
    fs.writeFileSync(
      index,
      html.replace(
        'data-openclaw-control-ui-build-id="' + next + "-",
        'data-openclaw-control-ui-build-id="' + previous + "-",
      ),
    );
    fs.renameSync(target, old);
    try {
      fs.renameSync(staged, target);
    } catch (error) {
      keep = true;
      fs.renameSync(old, target);
      keep = false;
      throw error;
    }
  } finally {
    if (!keep) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [action, root, prefix, expectedSHA] = process.argv.slice(2);
  if (action === "fingerprint") {
    console.log(gatewayFingerprint(root));
  } else if (action === "publish") {
    publishUI(root, prefix, expectedSHA);
  } else {
    throw new Error("Unknown installer action");
  }
}
