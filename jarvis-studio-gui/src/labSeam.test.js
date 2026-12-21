// The lab (lab/CONTRACTS.md, section 1) sends a debug build's requests to a stand-in server
// on the laptop, and the keys in them go too. No release build may be able to do that: these
// checks read what one is made of, the JavaScript bundle and both Kotlin source sets.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import viteConfig, { labBuild } from "../vite.config.js";

const SERVER = "127.0.0.1:8787";
const at = (path) => new URL(`../src-tauri/${path}`, import.meta.url);
const plugin = "tauri-plugin-phone/android/";
const read = (path) => readFileSync(at(path), "utf8");

/** Every Kotlin, Java, Rust and manifest file under a folder, comments and all. */
const sources = (dir) =>
  readdirSync(at(dir), { recursive: true })
    .map((f) => String(f).replaceAll("\\", "/"))
    .filter((f) => /\.(kt|java|rs|xml|kts|json|toml)$/.test(f))
    .map((f) => ({ file: `${dir}${f}`, text: read(`${dir}${f}`) }));

/** The network client, bundled as `vite build` does it. */
async function bundle(define) {
  const out = await build({
    configFile: false,
    logLevel: "silent",
    define,
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL("./brain/tools/httpClient.ts", import.meta.url)),
        formats: ["es"],
      },
      minify: "esbuild",
    },
  });
  return [out]
    .flat()[0]
    .output.map((o) => o.code ?? "")
    .join("\n");
}

describe("the lab's switch", () => {
  it("refuses any build that isn't a debug one", () => {
    expect(() => labBuild({ JARVIS_LAB: "1" })).toThrow(/only a debug build/);
    expect(() => labBuild({ JARVIS_LAB: "1", TAURI_ENV_DEBUG: "false" })).toThrow();
    expect(() => labBuild({ JARVIS_LAB: "yes", TAURI_ENV_DEBUG: "" })).toThrow();
  });

  it("is off unless asked for", () => {
    expect(labBuild({})).toBe(false);
    expect(labBuild({ TAURI_ENV_DEBUG: "true" })).toBe(false);
    expect(labBuild({ JARVIS_LAB: "0", TAURI_ENV_DEBUG: "true" })).toBe(false);
    expect(labBuild({ JARVIS_LAB: "1", TAURI_ENV_DEBUG: "true" })).toBe(true);
    expect(viteConfig.define).toEqual({ __JARVIS_LAB__: false });
  });

  it("leaves nothing of the lab in the bundle when it's off", async () => {
    const off = await bundle(viteConfig.define);
    expect(off).toContain("Network request to");
    expect(off).not.toContain(SERVER);
    // The same check on a lab build finds it, so the line above can fail.
    expect(await bundle({ __JARVIS_LAB__: true })).toContain(SERVER);
  }, 60_000);
});

describe("the Kotlin a release build compiles", () => {
  const release = [
    ...sources(`${plugin}src/main/`),
    ...sources(`${plugin}src/release/`),
    ...sources("gen/android/app/src/main/"),
    ...sources("src/"),
    ...sources("tauri-plugin-phone/src/"),
    ...sources("capabilities/"),
  ];

  it("doesn't know the lab's server or its switch", () => {
    expect(release.length).toBeGreaterThan(50);
    expect(release.filter((s) => s.text.includes("8787")).map((s) => s.file)).toEqual([]);
    expect(release.filter((s) => s.text.includes("BuildConfig.LAB")).map((s) => s.file)).toEqual(
      [],
    );
  });

  it("has a LabNet that gives back the address it was given, and nothing else", () => {
    expect(
      readdirSync(at(`${plugin}src/release/`), { recursive: true })
        .map(String)
        .sort(),
    ).toEqual(["java", expect.stringMatching(/^java[\\/]LabNet\.kt$/)]);
    const code = read(`${plugin}src/release/java/LabNet.kt`)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, " ")
      .trim();
    expect(code).toBe(
      "package com.jarvis.phone object LabNet { fun url(url: String): String = url }",
    );
  });

  it("has the switch in the debug build type only", () => {
    const gradle = read(`${plugin}build.gradle.kts`);
    const debug = gradle.match(/getByName\("debug"\) \{([\s\S]*?)\n {8}\}/)[1];
    expect(debug).toContain('buildConfigField("boolean", "LAB"');
    expect(gradle.split("JARVIS_LAB")).toHaveLength(2);
    expect(gradle.split("buildConfigField")).toHaveLength(2);
  });
});

describe("the phone's own requests", () => {
  it("go through LabNet at the connection, so a lab run can't reach a real model", () => {
    for (const [file, address] of [
      ["NativeOperator.kt", "r.url"],
      ["RoutineBrief.kt", "weatherUrl(p)"],
      ["TelegramBot.kt", '"$API$tok/$method"'],
    ]) {
      const opened = [
        ...read(`${plugin}src/main/java/${file}`).matchAll(/URL\((.*)\)\.openConnection\(\)/g),
      ].map((m) => m[1]);
      expect(opened, file).toEqual([`LabNet.url(${address})`]);
    }
  });
});
