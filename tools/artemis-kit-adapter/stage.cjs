"use strict";

const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const native = path.join(root, "advanced/artemis-react-native");

// One implementation for each surface. The pure core and compatibility
// package are staged from the same sources, not separately maintained forks.
const coreModules = [
    ["realtime", "realtime-core", "module.exports = { createArtemisSubscriptionSession, createArtemisSubscriptionPool, watchArtemisFinalizedAccount, createArtemisWebSocketHost, openArtemisWebSocketHost, createArtemisKitSubscriptionsTransport, ArtemisSubscriptionGapError, ArtemisSubscriptionRpcError };"],
    ["text", "text-core", "module.exports = { createArtemisTextCodec };"],
    ["binary", "binary-core", "module.exports = { compileArtemisLayout, asArtemisCodec, offsetArtemisCodec };"],
    ["address", "address-core", "module.exports = { decodeArtemisAddress, encodeArtemisAddress, tryDecodeArtemisAddress };"],
    ["keys", "keys-core", "module.exports = { artemisSha256, artemisSha512, createArtemisKeyPair, generateArtemisKeyPair, grindArtemisKeyPair, grindArtemisKeyPairs, verifyArtemisSignature, createArtemisVerifier, isArtemisOnCurve, createArtemisProgramAddress, findArtemisProgramAddress, createArtemisAddressWithSeed, encodeArtemisSignature, decodeArtemisSignature, encodeArtemisKeyFile, decodeArtemisKeyFile };"],
    ["webcrypto", "webcrypto-core", "module.exports = { createArtemisSubtleCrypto, installArtemisWebCrypto, isArtemisCryptoKey };"],
    ["legacy", "legacy-core", "module.exports = { LEGACY_WIRE_LIMITS, prepareArtemisLegacy, compileArtemisLegacy, inspectArtemisLegacyTransaction, selectArtemisLookupCoverage };"],
    ["transaction", "kit-transaction-core", "module.exports = { compileArtemisKitTransaction, measureArtemisKitTransaction, encodeArtemisKitTransaction, decodeArtemisKitTransaction, decompileArtemisKitTransactionMessage, compressArtemisKitTransactionMessage, createArtemisKitTransactionMeter };"],
    ["signers", "signers-core", "module.exports = { createArtemisKeyPairSigner, generateArtemisKeyPairSigner, grindArtemisKeyPairSigner, grindArtemisKeyPairSigners, createArtemisNoopSigner, partiallySignArtemisKitTransaction, signArtemisKitTransaction, isArtemisKitTransactionFullySigned, getArtemisKitTransactionSignature, verifyArtemisKitTransaction, partiallySignArtemisKitTransactionMessage, signArtemisKitTransactionMessage, signAndSendArtemisKitTransactionMessage };"],
    ["v1", "v1-core", "module.exports = { CURRENT_V1_LIMITS, measureArtemisV1, compileArtemisV1, prepareArtemisV1, prepareArtemisV1WithBudget, inspectArtemisV1Transaction, ARTEMIS_V1_FEATURES, createArtemisV1CapabilityReader };"],
    ["rpc", "kit-rpc-core", "module.exports = { createArtemisRpcTransport, createArtemisKitRpcTransport, ArtemisKitRpcProtocolError, createArtemisFetchRpcHost, ArtemisRpcHttpError };"],
    ["json", "rpc-json", "module.exports = { parseArtemisRpcJson, stringifyArtemisRpcJson, artemisRpcJsonCodec };"],
    ["rpc-api", "rpc-api-core", "module.exports = { createArtemisRpc, ArtemisRpcError, ARTEMIS_RPC_METHODS, ARTEMIS_RPC_NUMBER_PATHS };"],
    ["accounts", "accounts-core", "module.exports = { ARTEMIS_BASE_ACCOUNT_SIZE, parseArtemisAccount, fetchArtemisAccount, fetchArtemisAccounts, fetchArtemisAccountFields, findArtemisProgramAccounts, artemisAccountFilters, parseArtemisParsedAccount, parseArtemisBase58Account, fetchArtemisParsedAccount, fetchArtemisParsedAccounts, decodeArtemisAccount, assertArtemisAccountExists, assertArtemisAccountsExist, assertArtemisAccountDecoded, assertArtemisAccountsDecoded };"],
    ["sysvars", "sysvars-core", "module.exports = { ARTEMIS_SYSVAR_ADDRESSES, artemisSysvarCodec, readArtemisSlotHistory, readArtemisSlotHashes, readArtemisStakeHistory, artemisEpochSchedule, artemisRentExemptMinimum, artemisStakeActivation, fetchArtemisSysvar, fetchArtemisSysvars, fetchArtemisStakeActivations };"],
    ["programs", "programs-core", "module.exports = { defineArtemisProgram, ArtemisProgramError };"],
    ["codama", "codama-core", "module.exports = { artemisProgramDefinitionFromCodama, artemisProgramFromCodama, ArtemisCodamaError };"],
    ["solana-programs", "solana-programs-core", "module.exports = { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisMemoProgram, artemisAddressLookupTableProgram, artemisStakeProgram, artemisToken2022Program, artemisSolanaProgramDefinition };"],
    ["plans", "plans-core", "module.exports = { artemisInstructionPlan, artemisSequentialPlan, artemisParallelPlan, artemisAtomicPlan, artemisInstructionsPackerPlan, artemisLinearPackerPlan, artemisReallocPackerPlan, createArtemisTransactionPlanner, planArtemisTransactions, createArtemisTransactionPlanExecutor, flattenArtemisPlan, summarizeArtemisPlanResult, remainingArtemisTransactionPlan, ArtemisPlanError };"],
    ["resources", "resources-core", "module.exports = { createArtemisResourceEstimator, reserveArtemisResourceLimits, ArtemisResourceError };"],
    ["offchain", "offchain-core", "module.exports = { ARTEMIS_OFFCHAIN_FORMATS, artemisOffchainMessage, artemisOffchainMessagesEqual, encodeArtemisOffchainMessage, decodeArtemisOffchainMessage, compileArtemisOffchainMessage, encodeArtemisOffchainEnvelope, decodeArtemisOffchainEnvelope, partiallySignArtemisOffchainEnvelope, signArtemisOffchainEnvelope, signArtemisOffchainMessage, verifyArtemisOffchainEnvelope, ArtemisOffchainError };"],
    ["introspection", "introspection-core", "module.exports = { readArtemisTransaction, walkArtemisInstructions, nestArtemisInstructions, parseArtemisInstructions, ArtemisIntrospectionError };"],
    ["lookup-tables", "lookup-tables-core", "module.exports = { fetchArtemisLookupTables, decodeArtemisLookupTable, artemisLookupTableAddressesAt, decompileArtemisKitTransactionMessageFetchingLookupTables, ArtemisLookupTableError };"],
    ["amounts", "amounts-core", "module.exports = { artemisDecimalAmounts, artemisBinaryAmounts, artemisTokenAmounts, artemisSolAmounts, artemisSol, artemisLamportsToSol, artemisSolToLamports, addArtemisAmounts, subtractArtemisAmounts, sumArtemisAmounts, multiplyArtemisAmount, divideArtemisAmount, shareOfArtemisAmount, splitArtemisAmount, negateArtemisAmount, absoluteArtemisAmount, compareArtemisAmounts, rescaleArtemisAmount, toSignedArtemisAmount, toUnsignedArtemisAmount, artemisAmountToString, formatArtemisAmount, artemisAmountToNumber, ArtemisAmountError };"],
    ["reactive", "reactive-core", "module.exports = { createArtemisActionStore, createArtemisStreamStore, createArtemisSlotTrackedStore, selectArtemisStore, createArtemisDataPublisher, artemisDataPublisherFromEventTarget, demultiplexArtemisDataPublisher, iterateArtemisDataPublisher, iterateArtemisStore, iterateArtemisSlotTracked, ArtemisReactiveError };"],
    ["typed-signers", "typed-signers-core", "module.exports = { ARTEMIS_TYPED_SIGNER_PROPOSAL, ARTEMIS_SIGNATURE_SCHEMES, PROPOSED_V2_LIMITS, artemisShake128, artemisShake256, createArtemisMlDsaKeyPair, generateArtemisMlDsaKeyPair, createArtemisMlDsaVerifier, verifyArtemisMlDsaSignature, findArtemisTypedSignerAddress, createArtemisTypedSignerAddress, measureArtemisV2, compileArtemisV2, inspectArtemisV2Transaction, signArtemisV2Transaction, createArtemisV2Verifier, verifyArtemisV2Transaction };"],
    ["confirmation", "confirmation-core", "module.exports = { createArtemisConfirmationTracker, createArtemisTransactionMessageSender, ArtemisConfirmationError };"],
    ["errors", "errors-core", "module.exports = { ARTEMIS_SOLANA_ERROR_CODES, ArtemisSolanaError, isArtemisSolanaError, artemisSolanaErrorName, artemisErrorFromJsonRpcError, artemisErrorFromTransactionError, artemisErrorFromInstructionError, unwrapArtemisSimulationError, toArtemisSolanaError, encodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorMessage };"],
    ["client", "client-core", "module.exports = { createArtemisClient, extendArtemisClient, withArtemisCleanup, disposeArtemisClient, buildArtemisClient, createArtemisMinimumBalance, createArtemisAccountFetching, createArtemisRpcInterfaces };"],
    ["promises", "promises-core", "module.exports = { artemisSafeRace, getArtemisAbortablePromise, isArtemisAbortError };"],
    ["functional", "functional-core", "module.exports = { artemisPipe };"]
];
const signerFooter = "module.exports = { createArtemisKitPartialSigner, createArtemisKitSendingSigner, ArtemisKitSubmissionError };";

// A surface may build on another core surface, and on nothing else. It names
// what it uses in one line per sibling, which staging links to the packaged file.
const siblingLine = /^const \{ ([\w, ]+) \} = require\("\.\/([a-z0-9-]+)\.js"\);/gm;

function loadSurface(name, stem, footer, directory, independent) {
    const source = fs.readFileSync(path.join(directory, stem + ".js"), "utf8");
    const types = fs.readFileSync(path.join(directory, stem + ".d.ts"), "utf8");
    const siblings = [];
    const body = source.replace(siblingLine, (line, names, target) => {
        const surface = coreModules.find(([, other]) => other === target);
        if (!independent || !surface || target === stem) throw new Error(name + " may only build on another core surface");
        siblings.push({ line, names, surface: surface[0] });
        return "";
    });
    if (source.split(footer).length !== 2 || !source.trimEnd().endsWith(footer) ||
        /\brequire\s*\(|\bBuffer\b|\bimport\s*\(|^\s*import\s/m.test(body)) {
        throw new Error(name + " must remain host-independent");
    }
    if (independent && /(?:from\s*|import\s*\(\s*)["']@solana\//.test(types)) {
        throw new Error(name + " must not require upstream SDK declarations");
    }
    return { name, source, types, footer, siblings };
}
function link(source, siblings, extension) {
    for (const { line, names, surface } of siblings) {
        const file = '"./' + surface + extension + '"';
        source = source.replace(line, extension === ".cjs"
            ? "const { " + names + " } = require(" + file + ");"
            : "import { " + names + " } from " + file + ";");
    }
    return source;
}
function exportFor(name) {
    return {
        import: { types: "./" + name + ".d.mts", default: "./" + name + ".mjs" },
        require: { types: "./" + name + ".d.cts", default: "./" + name + ".cjs" }
    };
}
function stagePackage(destination, independent) {
    const manifest = JSON.parse(fs.readFileSync(path.join(native, "package.json"), "utf8"));
    const surfaces = coreModules.map(([name, stem, footer]) => loadSurface(name, stem, footer, __dirname, true));
    const signer = independent ? null : loadSurface("index", "kit-core", signerFooter, native, false);
    const pkg = {
        name: independent ? "@selenus/artemis-core" : "@selenus/artemis-kit-adapter",
        version: manifest.version,
        private: true,
        description: independent
            ? "Independent Solana address, transaction wire, JSON and RPC primitives."
            : "Independent Solana wire primitives and Kit signing/RPC adapters.",
        license: "Apache-2.0",
        repository: manifest.repository,
        homepage: manifest.homepage,
        type: "commonjs",
        main: "./index.cjs",
        module: "./index.mjs",
        types: "./index.d.cts",
        sideEffects: false,
        exports: { ".": exportFor("index") },
        files: ["index.cjs", "index.mjs", "index.d.cts", "index.d.mts", "README.md", "LICENSE"]
    };
    if (!independent) {
        pkg.peerDependencies = { "@solana/kit": ">=8.6.0 <9" };
        pkg.peerDependenciesMeta = { "@solana/kit": { optional: true } };
    }
    fs.mkdirSync(destination, { recursive: true });
    const write = (name, content) => fs.writeFileSync(path.join(destination, name), content);
    function emit(surface) {
        const {name, source, types, footer, siblings} = surface;
        write(name + ".cjs", link(source, siblings, ".cjs"));
        write(name + ".mjs", link(source, siblings, ".mjs").replace(footer, footer.replace("module.exports = ", "export ")));
        write(name + ".d.cts", types);
        write(name + ".d.mts", types.replace(/\.cjs(["'])/g, ".mjs$1"));
    }
    for (const surface of surfaces) {
        emit(surface);
        pkg.exports["./" + surface.name] = exportFor(surface.name);
        for (const extension of [".cjs", ".mjs", ".d.cts", ".d.mts"]) pkg.files.push(surface.name + extension);
    }
    if (signer) emit(signer);
    else {
        // Explicit subpath imports avoid loading unrelated core components.
        const names = surfaces.map(s => s.name);
        write("index.cjs", '"use strict";\nmodule.exports = Object.assign({}, ' +
            names.map(name => 'require("./' + name + '.cjs")').join(", ") + ');\n');
        for (const [file, extension] of [["index.mjs", ".mjs"], ["index.d.cts", ".cjs"], ["index.d.mts", ".mjs"]]) {
            write(file, names.map(name => 'export * from "./' + name + extension + '";').join("\n") + "\n");
        }
    }
    // The Node worker entry stays outside the portable root module graph.
    const poolTypes = fs.readFileSync(path.join(__dirname, "key-pool.d.cts"), "utf8");
    for (const file of ["key-pool.cjs", "key-worker.cjs"]) {
        write(file, fs.readFileSync(path.join(__dirname, file), "utf8").replace("./keys-core.js", "./keys.cjs"));
    }
    write("key-pool.mjs", 'export { createArtemisKeySearchPool } from "./key-pool.cjs";\n');
    write("key-pool.d.cts", poolTypes);
    write("key-pool.d.mts", poolTypes.replace("./keys.cjs", "./keys.mjs"));
    pkg.exports["./key-pool"] = { node: exportFor("key-pool") };
    pkg.files.push("key-pool.cjs", "key-pool.mjs", "key-pool.d.cts", "key-pool.d.mts", "key-worker.cjs");
    // Key files need a file system, so they are a Node entry of their own beside the portable text form in /keys.
    const fileTypes = fs.readFileSync(path.join(__dirname, "key-files.d.cts"), "utf8");
    write("key-files.cjs", fs.readFileSync(path.join(__dirname, "key-files.cjs"), "utf8").replace("./keys-core.js", "./keys.cjs"));
    write("key-files.mjs", 'export { writeArtemisKeyFile, readArtemisKeyFile } from "./key-files.cjs";\n');
    write("key-files.d.cts", fileTypes);
    write("key-files.d.mts", fileTypes.replace("./keys.cjs", "./keys.mjs"));
    pkg.exports["./key-files"] = { node: exportFor("key-files") };
    pkg.files.push("key-files.cjs", "key-files.mjs", "key-files.d.cts", "key-files.d.mts");
    write("package.json", JSON.stringify(pkg, null, 2) + "\n");
    fs.copyFileSync(path.join(__dirname, independent ? "CORE_README.md" : "README.md"), path.join(destination, "README.md"));
    fs.copyFileSync(path.join(root, "LICENSE"), path.join(destination, "LICENSE"));
    return pkg;
}

function stage(destination = path.join(root, "build/artemis-kit-adapter")) {
    return stagePackage(destination, false);
}
function stageCore(destination = path.join(root, "build/artemis-core")) {
    return stagePackage(destination, true);
}
if (require.main === module) {
    if (process.argv[2] === "--core") stageCore(process.argv[3]);
    else stage(process.argv[2]);
}
module.exports = { stage, stageCore };
