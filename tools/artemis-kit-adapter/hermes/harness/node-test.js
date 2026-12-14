"use strict";
// Runs the tests of a file one after another and prints TAP-like lines. Same call shapes as node:test.
var tests = [];
function test(name, options, run) {
    if (typeof options === "function") { run = options; options = {}; }
    tests.push({ name: name, options: options || {}, run: run });
}
test.test = test;
test.skip = function (name) { tests.push({ name: name, options: { skip: true }, run: function () {} }); };
// What `t.mock.timers` offers, for the timer calls the tests fake.
function mockTimers() {
    var real = null, now = 0, serial = 0, timers = [];
    function add(run, ms, args, every) {
        var id = ++serial;
        timers.push({ id: id, at: now + (ms > 0 ? ms : 1), run: run, args: args, every: every });
        return id;
    }
    function remove(id) { timers = timers.filter(function (each) { return each.id !== id; }); }
    return {
        enable: function (options) {
            if (real !== null) return;
            var apis = options && options.apis ? options.apis : ["setTimeout", "setInterval", "setImmediate", "Date"];
            real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval,
                clearInterval: globalThis.clearInterval, setImmediate: globalThis.setImmediate, clearImmediate: globalThis.clearImmediate, dateNow: Date.now };
            now = options && typeof options.now === "number" ? options.now : 0;
            if (apis.indexOf("setTimeout") >= 0) {
                globalThis.setTimeout = function (run, ms) { return add(run, ms, Array.prototype.slice.call(arguments, 2), 0); };
                globalThis.clearTimeout = remove;
            }
            if (apis.indexOf("setInterval") >= 0) {
                globalThis.setInterval = function (run, ms) { return add(run, ms, Array.prototype.slice.call(arguments, 2), ms > 0 ? ms : 1); };
                globalThis.clearInterval = remove;
            }
            if (apis.indexOf("setImmediate") >= 0) {
                globalThis.setImmediate = function (run) { return add(run, 0, Array.prototype.slice.call(arguments, 1), 0); };
                globalThis.clearImmediate = remove;
            }
            if (apis.indexOf("Date") >= 0) Date.now = function () { return now; };
        },
        tick: function (ms) {
            var end = now + (ms === undefined ? 1 : ms);
            for (;;) {
                var next = null;
                for (var i = 0; i < timers.length; i++) {
                    if (timers[i].at <= end && (next === null || timers[i].at < next.at || (timers[i].at === next.at && timers[i].id < next.id))) next = timers[i];
                }
                if (next === null) break;
                now = next.at;
                if (next.every > 0) next.at += next.every; else remove(next.id);
                next.run.apply(undefined, next.args);
            }
            now = end;
        },
        reset: function () {
            if (real === null) return;
            globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout;
            globalThis.setInterval = real.setInterval; globalThis.clearInterval = real.clearInterval;
            globalThis.setImmediate = real.setImmediate; globalThis.clearImmediate = real.clearImmediate;
            Date.now = real.dateNow;
            real = null; timers = [];
        }
    };
}
async function runAll() {
    var passed = 0, failed = 0, skipped = 0, started = __now();
    for (var each of tests) {
        if (each.options.skip) { skipped++; console.log("ok - " + each.name + " # SKIP"); continue; }
        var after = [], diagnostics = [], timers = mockTimers();
        var context = { name: each.name, diagnostic: function (text) { diagnostics.push(text); }, after: function (run) { after.push(run); },
            mock: { timers: timers }, skip: function () {} };
        var began = __now(), error = null;
        try { await each.run(context); } catch (caught) { error = caught === null || caught === undefined ? new Error("threw " + caught) : caught; }
        for (var i = after.length - 1; i >= 0; i--) { try { await after[i](); } catch (caught) { if (error === null) error = caught; } }
        timers.reset();
        var took = (__now() - began).toFixed(1) + " ms";
        if (error === null) { passed++; console.log("ok - " + each.name + " (" + took + ")"); }
        else {
            failed++;
            console.log("not ok - " + each.name + " (" + took + ")");
            console.log("  " + String(error && error.message !== undefined ? (error.name || "Error") + ": " + error.message : error).split("\n").join("\n  "));
            if (error && error.stack) console.log("  " + String(error.stack).split("\n").slice(0, 6).join("\n  "));
        }
        for (var text of diagnostics) console.log("# " + text);
    }
    console.log("# tests " + tests.length + " pass " + passed + " fail " + failed + " skipped " + skipped + " in " + (__now() - started).toFixed(0) + " ms");
    globalThis.__testSummary = { tests: tests.length, passed: passed, failed: failed, skipped: skipped };
    globalThis.__exitCode = failed > 0 ? 1 : 0;
}
// Once the file that registered the tests has finished loading.
setTimeout(function () { runAll().catch(function (error) { console.log("runner failed: " + (error && error.stack || error)); globalThis.__exitCode = 2; }); }, 0);
module.exports = test;
