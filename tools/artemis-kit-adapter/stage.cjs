"use strict";

const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const native = path.join(root, "advanced/artemis-react-native");
const footer = "module.exports = { createArtemisKitPartialSigner, createArtemisKitSendingSigner, ArtemisKitSubmissionError };";

/** Stage a private, standalone package from the same implementation as the RN entry point. */
function stage(destination = path.join(root, "build/artemis-kit-adapter")) {
    const manifest = JSON.parse(fs.readFileSync(path.join(native, "package.json"), "utf8"));
    const source = fs.readFileSync(path.join(native, "kit-core.js"), "utf8");
    if (source.split(footer).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(source)) {
        throw new Error("Kit core must remain host-independent and use the known export surface");
    }
    const declaration = fs.readFileSync(path.join(native, "kit-core.d.ts"), "utf8");
    const pkg = {
        name: "@selenus/artemis-kit-adapter",
        version: manifest.version,
        private: true,
        description: "Host-independent Solana Kit signer adapters for Artemis compiled-message bridges.",
        license: "Apache-2.0",
        repository: manifest.repository,
        homepage: manifest.homepage,
        type: "commonjs",
        main: "./index.cjs",
        module: "./index.mjs",
        types: "./index.d.cts",
        sideEffects: false,
        exports: {
            ".": {
                import: { types: "./index.d.mts", default: "./index.mjs" },
                require: { types: "./index.d.cts", default: "./index.cjs" },
            },
        },
        files: ["index.cjs", "index.mjs", "index.d.cts", "index.d.mts", "README.md", "LICENSE"],
        peerDependencies: { "@solana/kit": ">=8.6.0 <9" },
        peerDependenciesMeta: { "@solana/kit": { optional: true } },
    };
    fs.mkdirSync(destination, { recursive: true });
    const write = (name, content) => fs.writeFileSync(path.join(destination, name), content);
    write("package.json", JSON.stringify(pkg, null, 2) + "\n");
    write("index.cjs", source);
    write("index.mjs", source.replace(footer, footer.replace("module.exports = ", "export ")));
    write("index.d.cts", declaration);
    write("index.d.mts", declaration);
    fs.copyFileSync(path.join(__dirname, "README.md"), path.join(destination, "README.md"));
    fs.copyFileSync(path.join(root, "LICENSE"), path.join(destination, "LICENSE"));
    return pkg;
}

if (require.main === module) stage(process.argv[2]);
module.exports = { stage };
