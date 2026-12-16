"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { stageCore } = require("./stage.cjs");

const page = `<!doctype html><meta charset="utf-8"><body>Starting<script type="module">
import * as core from "./index.mjs";
function check(ok) { if (!ok) throw Error("browser check failed"); }
try {
    const members = { 3: "Idle", 12: "Sent", Idle: 3, Sent: 12 };
    const layout = core.compileArtemisLayout({ kind: "struct", fields: [
        ["status", { kind: "option", representation: "kit",
            item: { kind: "tsEnum", members, useValuesAsDiscriminators: true } }],
        ["flags", { kind: "bitArray", size: 1 }],
        ["text", { kind: "utf8", maxLength: 16 }]
    ] });
    const bytes = layout.encode({ status: { __option: "Some", value: 12 }, flags: [true], text: "café" });
    const result = layout.decode(bytes);
    check(bytes[0] === 1 && bytes[1] === 12 && bytes[2] === 128);
    check(result.status.value === 12 && result.flags[0] && result.text === "café");
    const key = core.generateArtemisKeyPair();
    try {
        const pubkey = core.decodeArtemisAddress(key.address);
        const signature = key.sign(bytes);
        check(core.verifyArtemisSignature(pubkey, signature, bytes));
        const verifier = core.createArtemisVerifier(pubkey);
        check(verifier.verify(signature, bytes));
        bytes[0] ^= 1;
        check(!verifier.verify(signature, bytes));
        check(!core.verifyArtemisSignature(pubkey, signature, bytes));
    } finally { key.destroy(); }
    document.body.textContent = "PASS " + navigator.userAgent;
} catch (error) { document.body.textContent = "FAIL " + error.message; }
</script>`;

async function main(executable) {
    if (!executable || !path.isAbsolute(executable)) throw Error("Pass the absolute path to Chrome or Edge");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artemis-browser-"));
    const root = path.join(dir, "core");
    const server = http.createServer((req, res) => {
        if (req.url === "/") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            return res.end(page);
        }
        if (/^\/[a-z0-9-]+\.mjs$/.test(req.url)) {
            const file = path.join(root, req.url.slice(1));
            if (fs.existsSync(file)) {
                res.writeHead(200, { "Content-Type": "text/javascript" });
                return res.end(fs.readFileSync(file));
            }
        }
        res.writeHead(404);
        res.end();
    });
    try {
        const pkg = stageCore(root);
        assert.equal(pkg.dependencies, undefined);
        assert.equal(pkg.peerDependencies, undefined);
        await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
        const url = "http://127.0.0.1:" + server.address().port + "/";
        const { stdout } = await promisify(execFile)(executable, [
            "--headless", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
            "--user-data-dir=" + path.join(dir, "profile"), "--dump-dom", url
        ], { timeout: 60000, windowsHide: true });
        assert.match(stdout, /<body>PASS /);
        console.log(stdout.match(/<body>([^<]+)/)[1]);
    } finally {
        server.close();
        fs.rmSync(dir, { force: true, recursive: true, maxRetries: 8, retryDelay: 250 });
    }
}

main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
