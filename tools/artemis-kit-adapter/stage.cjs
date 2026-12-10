"use strict";

const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const native = path.join(root, "advanced/artemis-react-native");
const footer = "module.exports = { createArtemisKitPartialSigner, createArtemisKitSendingSigner, ArtemisKitSubmissionError };";
const rpcFooter = "module.exports = { createArtemisKitRpcTransport, ArtemisKitRpcProtocolError, createArtemisFetchRpcHost, ArtemisRpcHttpError };";
const legacyFooter = "module.exports = { LEGACY_WIRE_LIMITS, prepareArtemisLegacy, compileArtemisLegacy };";
const addressFooter = "module.exports = { decodeArtemisAddress, encodeArtemisAddress };";
const v1Footer = "module.exports = { CURRENT_V1_LIMITS, measureArtemisV1, compileArtemisV1, prepareArtemisV1, prepareArtemisV1WithBudget };";
const jsonFooter = "module.exports = { parseArtemisRpcJson, stringifyArtemisRpcJson, artemisRpcJsonCodec };";

/** Stage a private, standalone package from the same implementation as the RN entry point. */
function stage(destination = path.join(root, "build/artemis-kit-adapter")) {
    const manifest = JSON.parse(fs.readFileSync(path.join(native, "package.json"), "utf8"));
    const source = fs.readFileSync(path.join(native, "kit-core.js"), "utf8");
    if (source.split(footer).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(source)) {
        throw new Error("Kit core must remain host-independent and use the known export surface");
    }
    const declaration = fs.readFileSync(path.join(native, "kit-core.d.ts"), "utf8");
    const rpc = fs.readFileSync(path.join(__dirname, "kit-rpc-core.js"), "utf8");
    if (rpc.split(rpcFooter).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(rpc)) {
        throw new Error("Kit RPC adapter must remain host-independent");
    }
    const rpcTypes = fs.readFileSync(path.join(__dirname, "kit-rpc-core.d.ts"), "utf8");
    const json = fs.readFileSync(path.join(__dirname, "rpc-json.js"), "utf8");
    if (json.split(jsonFooter).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(json)) {
        throw new Error("RPC JSON codec must remain host-independent");
    }
    const jsonTypes = fs.readFileSync(path.join(__dirname, "rpc-json.d.ts"), "utf8");
    const v1 = fs.readFileSync(path.join(__dirname, "v1-core.js"), "utf8");
    if (v1.split(v1Footer).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(v1)) {
        throw new Error("V1 compiler must remain host-independent");
    }
    const v1Types = fs.readFileSync(path.join(__dirname, "v1-core.d.ts"), "utf8");
    const address = fs.readFileSync(path.join(__dirname, "address-core.js"), "utf8");
    if (address.split(addressFooter).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(address)) {
        throw new Error("Address codec must remain host-independent");
    }
    const addressTypes = fs.readFileSync(path.join(__dirname, "address-core.d.ts"), "utf8");
    const legacy = fs.readFileSync(path.join(__dirname, "legacy-core.js"), "utf8");
    if (legacy.split(legacyFooter).length !== 2 || /\brequire\s*\(|\bBuffer\b/.test(legacy)) {
        throw new Error("Legacy/V0 compiler must remain host-independent");
    }
    const legacyTypes = fs.readFileSync(path.join(__dirname, "legacy-core.d.ts"), "utf8");
    const pkg = {
        name: "@selenus/artemis-kit-adapter",
        version: manifest.version,
        private: true,
        description: "Independent Solana address and V1 wire codecs, Kit signing/RPC adapters and optional streaming HTTP host.",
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
            "./rpc": {
                import: { types: "./rpc.d.mts", default: "./rpc.mjs" },
                require: { types: "./rpc.d.cts", default: "./rpc.cjs" },
            },
            "./address": {
                import: { types: "./address.d.mts", default: "./address.mjs" },
                require: { types: "./address.d.cts", default: "./address.cjs" },
            },
            "./legacy": {
                import: { types: "./legacy.d.mts", default: "./legacy.mjs" },
                require: { types: "./legacy.d.cts", default: "./legacy.cjs" },
            },
            "./v1": {
                import: { types: "./v1.d.mts", default: "./v1.mjs" },
                require: { types: "./v1.d.cts", default: "./v1.cjs" },
            },
            "./json": {
                import: { types: "./json.d.mts", default: "./json.mjs" },
                require: { types: "./json.d.cts", default: "./json.cjs" },
            },
        },
        files: ["index.cjs", "index.mjs", "index.d.cts", "index.d.mts", "rpc.cjs", "rpc.mjs", "rpc.d.cts", "rpc.d.mts", "json.cjs", "json.mjs", "json.d.cts", "json.d.mts", "v1.cjs", "v1.mjs", "v1.d.cts", "v1.d.mts", "address.cjs", "address.mjs", "address.d.cts", "address.d.mts", "legacy.cjs", "legacy.mjs", "legacy.d.cts", "legacy.d.mts", "README.md", "LICENSE"],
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
    write("rpc.cjs", rpc);
    write("rpc.mjs", rpc.replace(rpcFooter, rpcFooter.replace("module.exports = ", "export ")));
    write("rpc.d.cts", rpcTypes);
    write("rpc.d.mts", rpcTypes);
    write("json.cjs", json);
    write("json.mjs", json.replace(jsonFooter, jsonFooter.replace("module.exports = ", "export ")));
    write("json.d.cts", jsonTypes);
    write("json.d.mts", jsonTypes.replace("./rpc.cjs", "./rpc.mjs"));
    write("address.cjs", address);
    write("address.mjs", address.replace(addressFooter, addressFooter.replace("module.exports = ", "export ")));
    write("address.d.cts", addressTypes);
    write("address.d.mts", addressTypes);
    write("legacy.cjs", legacy);
    write("legacy.mjs", legacy.replace(legacyFooter, legacyFooter.replace("module.exports = ", "export ")));
    write("legacy.d.cts", legacyTypes);
    write("legacy.d.mts", legacyTypes);
    write("v1.cjs", v1);
    write("v1.mjs", v1.replace(v1Footer, v1Footer.replace("module.exports = ", "export ")));
    write("v1.d.cts", v1Types);
    write("v1.d.mts", v1Types);
    fs.copyFileSync(path.join(__dirname, "README.md"), path.join(destination, "README.md"));
    fs.copyFileSync(path.join(root, "LICENSE"), path.join(destination, "LICENSE"));
    return pkg;
}

if (require.main === module) stage(process.argv[2]);
module.exports = { stage };
