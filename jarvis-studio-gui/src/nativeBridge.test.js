// The native bridge has three layers: TS invokes a Rust command, Rust passes a typed
// request to Kotlin, and Kotlin's reply comes back through a Rust type. Serde keeps only
// the fields those Rust types name, so a field added in TS and Kotlin but not in Rust is
// dropped without an error. That is how "send it to Papa on WhatsApp" failed on the
// 2026-12-14 phone test: the saved file's path never reached the TS, and the file to
// attach would never have reached Kotlin. These checks read the sources of all three.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const plugin = new URL("../src-tauri/tauri-plugin-phone/", import.meta.url);
const rust = (file) => readFileSync(new URL(`src/${file}`, plugin), "utf8");
const kotlinDir = new URL("android/src/main/java/", plugin);
const kotlin = readdirSync(kotlinDir)
  .filter((f) => f.endsWith(".kt"))
  .map((f) => readFileSync(new URL(f, kotlinDir), "utf8"))
  .join("\n");

const camel = (name) => name.replace(/_(\w)/g, (_, c) => c.toUpperCase());

/** Rust struct name -> the JSON field names serde reads and writes. */
function rustStructs() {
  const structs = new Map();
  const models = rust("models.rs");
  for (const m of models.matchAll(/((?:#\[[^\]]*\]\s*)*)pub struct (\w+)\s*\{([^}]*)\}/g)) {
    const renameAll = /rename_all\s*=\s*"camelCase"/.test(m[1]);
    const renamed = new Map(
      [
        ...m[3].matchAll(
          /#\[serde\([^\]]*\brename\s*=\s*"(\w+)"[^\]]*\]\s*(?:\/\/\/[^\n]*\n\s*)*pub (\w+)/g,
        ),
      ].map((r) => [r[2], r[1]]),
    );
    const fields = [...m[3].matchAll(/(?:^|[{,\s])pub (\w+)\s*:/g)].map((f) => f[1]);
    structs.set(
      m[2],
      fields.map((f) => renamed.get(f) ?? (renameAll ? camel(f) : f)),
    );
  }
  return structs;
}

/** Every mobile command: its Rust name, request and reply types, and Kotlin function. */
function mobileCommands() {
  return [
    ...rust("mobile.rs").matchAll(
      /mobile_command!\((\w+)\((?:\w+:\s*(\w+))?\)\s*->\s*([\w:]+),\s*"(\w+)"\)/g,
    ),
  ].map(([, name, request, reply, kotlinFn]) => ({ name, request, reply, kotlinFn }));
}

/** The fields of the Kotlin class a command parses its arguments into. */
function kotlinArgs(kotlinFn) {
  const body = kotlin.match(
    new RegExp(`fun ${kotlinFn}\\(invoke: Invoke\\)[^{]*\\{([\\s\\S]{0,600})`),
  );
  const cls = body?.[1].match(/parseArgs\((\w+)::class\.java\)/)?.[1];
  if (!cls) return null;
  const decl = kotlin.match(new RegExp(`class ${cls}\\s*\\{([\\s\\S]*?)\\n\\}`));
  const vars = [
    ...(decl?.[1] ?? "").matchAll(/^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:var|val) (\w+)\s*:/gm),
  ];
  return { cls, fields: vars.map((v) => v[1]) };
}

// A command that shares a Kotlin class with another and doesn't need these fields.
const UNUSED_HERE = {
  tv_capture: ["command"], // TvShellArgs: a capture runs no shell command
  decision_status: ["answer", "by", "shown"], // DecisionIdArgs: reading a decision answers nothing
};

describe("the native bridge keeps every field", () => {
  const structs = rustStructs();
  const commands = mobileCommands();

  it("finds the commands and their types", () => {
    expect(commands.length).toBeGreaterThan(50);
    expect(structs.get("CommActionRequest")).toContain("route");
  });

  it("passes every Kotlin argument through Rust", () => {
    const dropped = [];
    for (const { name, request, kotlinFn } of commands) {
      if (!request) continue;
      const args = kotlinArgs(kotlinFn);
      if (!args) continue;
      const kept = structs.get(request) ?? [];
      const lost = args.fields.filter((f) => !kept.includes(f) && !UNUSED_HERE[name]?.includes(f));
      if (lost.length) dropped.push(`${name}: ${request} lacks ${lost.join(", ")} (${args.cls})`);
    }
    expect(dropped).toEqual([]);
  });

  it("brings a saved file's path back, and the file to attach in", () => {
    const save = commands.find((c) => c.name === "artifact_action");
    expect(structs.get(save.reply)).toEqual(
      expect.arrayContaining(["ok", "summary", "path", "name", "bytes"]),
    );
    expect(structs.get("CommActionRequest")).toContain("file");
    // The send's reply says what was attached and that it isn't sent: keep it whole.
    expect(commands.find((c) => c.name === "comm_action").reply).toBe("serde_json::Value");
    expect(rust("commands.rs")).toMatch(/comm_action\([^)]*\bfile: String[^)]*\)/);
  });
});
