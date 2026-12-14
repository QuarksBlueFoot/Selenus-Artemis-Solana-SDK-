"use strict";

// Writes solana-programs-core.js and its declarations from the Codama IDLs the
// program repositories publish. The IDLs are not kept in this repository: each
// is fetched at a fixed commit and checked against a recorded SHA-256.
//
//   node build-solana-programs.cjs --fetch <directory>   download the IDLs
//   node build-solana-programs.cjs <directory>           write the two files
//   node build-solana-programs.cjs --check <directory>   fail if they are out of date
//
// The commits are the ones the generated clients named beside them were
// released from, so the tests can compare both against the same description.

const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { artemisProgramDefinitionFromCodama } = require("./codama-core.js");

const SOURCES = [
    { file: "system.json", repository: "solana-program/system", commit: "e9cb05138ea802b01f1ddf79ea140dcd765c9db6", client: "@solana-program/system@0.16.0",
        sha256: "bb1a83194457a7fc735f9e5a806ecaced94a17276fc7b45f356171810f15b63a", programs: [["system", undefined, "System"]] },
    { file: "token.json", repository: "solana-program/token", commit: "31646dce3df0a03d468a14913f01b9fd3c3adad0", client: "@solana-program/token@0.18.0",
        sha256: "33add106ed36fead9222bfd882f1b364f3c4714346becefd5fa6068652b0cc33", programs: [["token", undefined, "Token"], ["associatedToken", "associatedToken", "AssociatedToken"]] },
    { file: "compute-budget.json", repository: "solana-program/compute-budget", commit: "e189b8ca25ecc283354b96f12cdcd6d7f4246921", client: "@solana-program/compute-budget@0.20.0",
        sha256: "1a2e18158513353622cb6e39c075dc06731af76975af33df1468966d24e1ca95", programs: [["computeBudget", undefined, "ComputeBudget"]] },
    { file: "memo.json", repository: "solana-program/memo", commit: "4a487432a7a57cc3739db43c6e7ac12fc96ff338", client: "@solana-program/memo@0.16.0",
        sha256: "13e1cd43277ec47113900e964087cc3627b9e83f3ca8eab9c8c5bf02114b571c", programs: [["memo", undefined, "Memo"]] },
    { file: "address-lookup-table.json", repository: "solana-program/address-lookup-table", commit: "03b77b9e852c6f4c361f47f49823b61fc2088f49", client: "@solana-program/address-lookup-table@0.16.0",
        sha256: "f23e8397def424afc9b38648ca3d7b7ed7fbcfa1c690af2c910b9e556bfd4a8a", programs: [["addressLookupTable", undefined, "AddressLookupTable"]] },
    { file: "stake.json", repository: "solana-program/stake", commit: "ba25b6c883e0144f0dded94ac8448acb65237e1d", client: "@solana-program/stake@0.11.0",
        sha256: "9527f716b5f449ce809ad6d3c05b4d4e743dff6c80242531df6a2f24067a6b9a", programs: [["stake", undefined, "Stake"]] },
    // Record exercises the runtime reader without a bundled definition.
    { file: "record.json", repository: "solana-program/record", commit: "e3739dd0c8c23bb9a0f049d4c9af0a5c0d4624ab", client: "@solana-program/record@0.6.0",
        sha256: "f966c9fab8b33d0724357922659619e0c059ee9e8b51a86ce3136c90e3cf39a7", programs: [] },
    { file: "token-2022.json", repository: "solana-program/token-2022", commit: "0273c2438be4de072703fa6d2c0641938a1ba0f9", client: "@solana-program/token-2022@0.20.2",
        sha256: "13cbda7213599f3312e1b7ffd1c7f176f36ebd74dba9feabe6e9a6874dc1d5d2", programs: [["token2022", undefined, "Token2022"]] }
];
// Functions a definition names and an IDL cannot hold. The lookup table
// program's client carries this one by hand as well.
const RESOLVERS = { addressLookupTable: '{ resolveExtendLookupTableBytes: scope => 32 * scope.argument("addresses").length }' };

function read(directory, source) {
    const bytes = fs.readFileSync(path.join(directory, source.file));
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (digest !== source.sha256) throw new Error(source.file + " is not the pinned IDL: SHA-256 " + digest);
    return JSON.parse(bytes.toString("utf8"));
}
async function fetchAll(directory) {
    fs.mkdirSync(directory, { recursive: true });
    for (const source of SOURCES) {
        const response = await fetch("https://raw.githubusercontent.com/" + source.repository + "/" + source.commit + "/idl.json");
        if (!response.ok) throw new Error(source.file + ": HTTP " + response.status);
        fs.writeFileSync(path.join(directory, source.file), Buffer.from(await response.arrayBuffer()));
        read(directory, source);
    }
}

// A definition as source text: JSON, one instruction, account type or error to a line.
function literal(value, bytes) {
    return JSON.stringify(value, (key, item) => item instanceof Uint8Array ? { $bytes: Array.from(item) } : item)
        .replace(/\{"\$bytes":(\[[\d,]*\])\}/g, (match, list) => bytes(list));
}
function body(definition, bytes, indent) {
    const lines = ["{", indent + "    name: " + JSON.stringify(definition.name) + ",", indent + "    address: " + JSON.stringify(definition.address) + ","];
    const groups = ["instructions", "accounts", "pdas", "errors"].filter(group => Object.keys(definition[group]).length > 0);
    groups.forEach((group, at) => {
        lines.push(indent + "    " + group + ": {");
        const names = Object.keys(definition[group]);
        names.forEach((name, i) => lines.push(indent + "        " + name + ": " + literal(definition[group][name], bytes) + (i === names.length - 1 ? "" : ",")));
        lines.push(indent + "    }" + (at === groups.length - 1 ? "" : ","));
    });
    lines.push(indent + "}");
    return lines.join("\n");
}
function build(directory) {
    const programs = [];
    for (const source of SOURCES) {
        const root = source.programs.length > 0 ? read(directory, source) : undefined;
        for (const [name, program, title] of source.programs) programs.push({ name, title, source, definition: artemisProgramDefinitionFromCodama(root, { program }) });
    }
    const functions = programs.map(program => "artemis" + program.title + "Program");
    const js = [
        '"use strict";', "",
        'const { defineArtemisProgram } = require("./programs-core.js");', "",
        "// Core programs as data. build-solana-programs.cjs writes this file from the",
        "// Codama IDLs the program repositories publish, at the commits it lists; edit",
        "// that script, not this file. A client is compiled the first time it is asked",
        "// for, so a program that is never used costs its definition and nothing more.", "",
        "const definitions = {",
        programs.map(program => "    // " + program.source.repository + " at " + program.source.commit.slice(0, 12) + "\n    " + program.name + ": () => (" +
            body(program.definition, list => "new Uint8Array(" + list + ")", "    ") + ")").join(",\n"),
        "};",
        "const resolvers = { " + Object.entries(RESOLVERS).map(([name, text]) => name + ": " + text).join(", ") + " };",
        "const shared = new Map();",
        "function client(name, options) {",
        "    if (options === undefined || options === null) {",
        "        let program = shared.get(name);",
        "        if (program === undefined) shared.set(name, program = defineArtemisProgram(definitions[name](), { resolvers: resolvers[name] }));",
        "        return program;",
        "    }",
        '    if (typeof options !== "object") throw new TypeError("Expected an options object");',
        "    return defineArtemisProgram(definitions[name](), { ...options, resolvers: { ...resolvers[name], ...options.resolvers } });",
        "}",
        ...programs.map(program => "const artemis" + program.title + "Program = options => client(" + JSON.stringify(program.name) + ", options);"),
        "/** The definition a bundled client is compiled from, as fresh data. */",
        "function artemisSolanaProgramDefinition(name) {",
        '    if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(definitions, name)) throw new TypeError("No bundled program named " + String(name));',
        "    return definitions[name]();",
        "}", "",
        "module.exports = { " + functions.join(", ") + ", artemisSolanaProgramDefinition };", ""
    ].join("\n");
    const types = [
        'import type { ArtemisProgram, ArtemisProgramDefinition, ArtemisProgramOptions } from "./programs.cjs";', "",
        "// Written by build-solana-programs.cjs. Each definition is declared as the data it is, so a client's",
        "// instructions, accounts and errors are typed by name without any generated code.", "",
        ...programs.flatMap(program => [
            "/** " + program.source.repository + " at " + program.source.commit.slice(0, 12) + ", the description " + program.source.client + " was generated from. */",
            "export type Artemis" + program.title + "ProgramDefinition = " + body(program.definition, () => "Uint8Array", "") + ";",
            "/** The " + program.definition.name + " program. Shared when called without options. */",
            "export function artemis" + program.title + "Program(options?: ArtemisProgramOptions): ArtemisProgram<Artemis" + program.title + "ProgramDefinition>;", ""
        ]),
        "/** The definition a bundled client is compiled from, as fresh data. */",
        "export function artemisSolanaProgramDefinition(name: " + programs.map(program => JSON.stringify(program.name)).join(" | ") + "): ArtemisProgramDefinition;", ""
    ].join("\n");
    return { js, types };
}

const [flag, target] = process.argv.slice(2);
const here = name => path.join(__dirname, name);
// The checked-in files may hold either line ending; the comparison is on content.
const same = (file, text) => fs.existsSync(file) && fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") === text;
(async () => {
    if (flag === "--fetch" && target) {
        await fetchAll(target);
        console.log("Fetched " + SOURCES.length + " IDLs into " + target);
    } else if (flag === "--check" && target) {
        const { js, types } = build(target);
        if (!same(here("solana-programs-core.js"), js) || !same(here("solana-programs-core.d.ts"), types)) {
            console.error("solana-programs-core is out of date: run build-solana-programs.cjs on the pinned IDLs");
            process.exit(1);
        }
        console.log("solana-programs-core matches the pinned IDLs");
    } else if (flag && !flag.startsWith("--")) {
        const { js, types } = build(flag);
        fs.writeFileSync(here("solana-programs-core.js"), js);
        fs.writeFileSync(here("solana-programs-core.d.ts"), types);
        console.log("Wrote solana-programs-core.js (" + js.length + " characters) and its declarations");
    } else {
        console.error("Usage: build-solana-programs.cjs [--fetch|--check] <directory>");
        process.exit(2);
    }
})().catch(error => { console.error(error.message); process.exit(1); });
