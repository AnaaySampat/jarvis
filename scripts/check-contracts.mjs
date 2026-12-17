import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(resolve(root, "jarvis-studio-gui/package.json"));
const Ajv = require("ajv");
// Each contract is versioned and pinned on its own. Windows must hold a byte-identical copy of
// ecosystem-v1; a newer contract it hasn't vendored yet is reported, not failed (it implements
// nothing from it until it does).
const CONTRACTS = [
  { name: "ecosystem-v1", windowsRequired: true },
  { name: "pc-tools-v1", windowsRequired: false },
  { name: "devices-v1", windowsRequired: false },
];
const windows = process.argv[2];
const lines = [];
for (const { name, windowsRequired } of CONTRACTS) {
  const directory = resolve(root, "contracts", name);
  const bundle = JSON.parse(readFileSync(resolve(directory, "bundle.json")));
  const fixtures = JSON.parse(readFileSync(resolve(directory, "golden.json")));
  const lock = JSON.parse(readFileSync(resolve(directory, "manifest.json")));
  if (bundle.version !== lock.version) throw new Error(`${name}: contract version differs from the pin`);
  const copyDir = windows ? resolve(windows, "contracts", name) : "";
  const vendored = Boolean(windows) && existsSync(copyDir);
  if (windows && !vendored && windowsRequired) throw new Error(`Windows has no copy of ${name}`);
  for (const [file, checksum] of Object.entries(lock.sha256)) {
    const bytes = readFileSync(resolve(directory, file));
    if (createHash("sha256").update(bytes).digest("hex") !== checksum)
      throw new Error(`Contract pin mismatch: ${name}/${file}`);
    if (vendored && !bytes.equals(readFileSync(resolve(copyDir, file))))
      throw new Error(`Windows contract copy differs: ${name}/${file}`);
  }
  const ajv = new Ajv({ allErrors: true });
  for (const fixture of fixtures) {
    const validate = ajv.compile(bundle.schemas[fixture.schema]);
    if (validate(fixture.value) !== fixture.valid)
      throw new Error(`Golden fixture failed: ${name} ${fixture.schema} ${JSON.stringify(validate.errors)}`);
  }
  const copy = !windows ? "" : vendored ? "; Windows copy matches" : "; not vendored by Windows yet";
  lines.push(`Contract ${name} ${bundle.version}: ${fixtures.length} golden fixtures passed${copy}.`);
}
console.log(lines.join("\n"));
