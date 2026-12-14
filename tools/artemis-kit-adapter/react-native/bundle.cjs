"use strict";

const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const metro = require("metro");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

async function build() {
    const root = __dirname;
    const dir = path.join(root, "build");
    const core = path.join(dir, "artemis-core");
    require("../stage.cjs").stageCore(core);
    const config = mergeConfig(getDefaultConfig(root), {
        projectRoot: root,
        watchFolders: [root],
        resolver: { extraNodeModules: { "@selenus/artemis-core": core } },
        maxWorkers: 1
    });
    fs.mkdirSync(path.join(dir, "bundle"), { recursive: true });
    const source = path.join(dir, "check.js");
    const { code } = await metro.runBuild(config, { entry: "index.js", platform: "android", dev: false, minify: true });
    fs.writeFileSync(source, code);
    const host = { win32: "win64-bin/hermesc.exe", linux: "linux64-bin/hermesc", darwin: "osx-bin/hermesc" };
    const compiler = path.join(root, "node_modules", "hermes-compiler", "hermesc", host[process.platform]);
    execFileSync(compiler, ["-O", "-w", "-emit-binary", "-out", path.join(dir, "bundle", "index.android.bundle"), source]);
}
build().catch(error => { console.error(error); process.exitCode = 1; });
