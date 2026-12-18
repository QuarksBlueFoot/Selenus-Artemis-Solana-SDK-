// Prepare one test or benchmark file for Hermes the way a React Native release build does: bundle it, run React
// Native's Babel preset with the Hermes profile over it, and compile the result to optimized bytecode.
//
//   node build.mjs <file> <output folder> [--kit] [--argv=a,b] [--device=<name>] [--source-only]
//
// --kit puts Kit's React Native build in the bundle, with the text polyfill a Kit application has to install.
import { build } from "esbuild";
import { transformSync } from "@babel/core";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const self = path.dirname(fileURLToPath(import.meta.url));
const here = path.join(self, "harness");
const tools = path.join(self, "node_modules");
const hermesc = path.join(tools, "hermes-compiler", "hermesc", ...({ win32: ["win64-bin", "hermesc.exe"], darwin: ["osx-bin", "hermesc"] }[process.platform] ?? ["linux64-bin", "hermesc"]));
const [entry, outDir, ...flags] = process.argv.slice(2);
const name = path.basename(entry).replace(/\.(c|m)?js$/, "");
const bundle = path.join(outDir, name + ".js");
// esbuild lifts a strict entry's "use strict" to the top of the bundle, where it makes the whole script strict: the
// file as Node runs it, and Kit's modules as Metro compiles them. Written after the banner, it would be a plain
// expression and leave everything but the modules that keep their own directive in sloppy mode, so it goes first.
const strict = /^(["'])use strict\1/.test(fs.readFileSync(entry, "utf8").replace(/^﻿/, ""));
await build({
    entryPoints: [entry], bundle: true, format: "iife", platform: "neutral", target: "esnext",
    alias: { "node:test": path.join(here, "node-test.js"), "node:assert/strict": path.join(here, "node-assert.js"), "node:assert": path.join(here, "node-assert.js"),
        ...Object.fromEntries(["perf_hooks", "os", "v8", "path", "fs"].map(name => ["node:" + name, path.join(here, "node-" + name + ".js")])),
        "node:module": path.join(here, flags.includes("--kit") ? "node-module.js" : "node-module-plain.js") },
    banner: { js: (strict ? "\"use strict\";" : "") + "globalThis.__argv=" + JSON.stringify(flags.filter(flag => flag.startsWith("--argv=")).flatMap(flag => flag.slice(7).split(",")).filter(Boolean)) +
        ";globalThis.__device=" + JSON.stringify((flags.find(flag => flag.startsWith("--device=")) || "--device=").slice(9)) + ";" },
    inject: [...(flags.includes("--kit") ? [path.join(here, "kit-globals.js")] : []), path.join(here, "globals.js")], nodePaths: [tools],
    mainFields: ["react-native", "browser", "module", "main"], conditions: ["react-native", "browser", "import", "default"],
    outfile: bundle, logLevel: "warning", legalComments: "none"
});
const transformed = transformSync(fs.readFileSync(bundle, "utf8"), {
    babelrc: false, configFile: false, sourceType: "script", compact: false, filename: bundle,
    presets: [[path.join(tools, "@react-native", "babel-preset"), { unstable_transformProfile: "hermes-stable", dev: false,
        disableImportExportTransform: true, enableBabelRuntime: false, disableStaticViewConfigsCodegen: true }]]
});
fs.writeFileSync(bundle, transformed.code);
if (!flags.includes("--source-only")) {
    execFileSync(hermesc, ["-O", "-w", "-emit-binary", "-out", path.join(outDir, name + ".hbc"), bundle], { stdio: "inherit" });
}
console.log(name, fs.statSync(bundle).size, "bytes of source");
