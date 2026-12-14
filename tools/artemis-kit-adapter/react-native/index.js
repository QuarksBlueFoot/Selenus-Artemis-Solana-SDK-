"use strict";

const React = require("react");
const { AppRegistry, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } = require("react-native");
const { compileArtemisLayout, asArtemisCodec, offsetArtemisCodec } = require("@selenus/artemis-core/binary");
const { createArtemisResourceEstimator } = require("@selenus/artemis-core/resources");
const { artemisSystemProgram } = require("@selenus/artemis-core/solana-programs");
const { createArtemisNoopSigner } = require("@selenus/artemis-core/signers");
const { createArtemisRpc } = require("@selenus/artemis-core/rpc-api");
const { createArtemisSubscriptionSession, openArtemisWebSocketHost } = require("@selenus/artemis-core/realtime");
const { artemisRpcJsonCodec } = require("@selenus/artemis-core/json");

function check(condition, message) {
    if (!condition) throw new Error(message);
}

function flags() {
    const layout = compileArtemisLayout({ kind: "struct", fields: [
        ["flags", { kind: "bitArray", size: 2, backward: true }],
        ["key", { kind: "option", tag: "none", item: "u16", noneValue: Uint8Array.of(255, 255) }]
    ] });
    const tail = offsetArtemisCodec(asArtemisCodec(layout), {
        preOffset: ({ wrapBytes }) => wrapBytes(-4),
        postOffset: ({ preOffset }) => preOffset
    });
    const target = new Uint8Array(12);
    const start = performance.now();
    for (let i = 0; i < 1000; i++) {
        const key = i & 1 ? null : i;
        tail.write({ flags: [true, false, true], key }, target, 3);
        const [record, end] = tail.read(target, 3);
        check(end === 3 && target[9] === 5 && record.key === key && record.flags[2], "Binary record mismatch");
    }
    return (performance.now() - start).toFixed(1);
}

function taggedOptions() {
    const state = { kind: "tsEnum", members: { 5: "Queued", 12: "Final", Queued: 5, Final: 12 },
        useValuesAsDiscriminators: true };
    const codec = compileArtemisLayout({ kind: "option", representation: "kit", item: state });
    const pending = codec.decode(Uint8Array.of(1, 5));
    check(pending.__option === "Some" && pending.value === 5, "Missing enum member");
    const absent = codec.decode(Uint8Array.of(0));
    check(absent.__option === "None", "Missing absent option");
    const final = codec.encode({ __option: "Some", value: 12 });
    check(final.length === 2 && final[0] === 1 && final[1] === 12, "Wrong enum bytes");
    let code;
    try { codec.decode(Uint8Array.of(1, 2)); } catch (error) { code = error.context?.__code; }
    check(code === 8078008, "Unexpected enum error");
}

async function fanout() {
    let receiver, requestId, registrations = 0;
    const session = createArtemisSubscriptionSession({
        listen(sink) { receiver = sink; return () => {}; },
        send(body) { registrations++; requestId = JSON.parse(body).id; },
        close() {}
    }, artemisRpcJsonCodec, { maxLeases: 256, queueCapacity: 32 });
    try {
        const readers = Array.from({ length: 256 }, () => session.subscribe("slotSubscribe"));
        check(registrations === 1, "Repeated subscription");
        receiver.message(JSON.stringify({ jsonrpc: "2.0", id: requestId, result: 1 }));
        await Promise.all(readers.map(reader => reader.ready()));
        let deliveries = 0;
        for (let start = 1; start <= 1024; start += 32) {
            for (let slot = start; slot < start + 32; slot++) {
                receiver.message(JSON.stringify({ jsonrpc: "2.0", method: "slotNotification",
                    params: { subscription: 1, result: { slot } } }));
            }
            const batches = await Promise.all(readers.map(reader => reader.readMany()));
            for (const batch of batches) {
                check(batch.length === 32 && batch.every((value, i) => value.slot === BigInt(start + i)), "Missed notification");
                deliveries += batch.length;
            }
            check(session.stats().bufferedChars === 0, "Queue accounting");
            await new Promise(resolve => setImmediate(resolve));
        }
        check(registrations === 1 && deliveries === 262144, "Unexpected fanout");
        return deliveries;
    } finally {
        session.close();
    }
}

async function liveSlot(signal) {
    const host = await openArtemisWebSocketHost(new WebSocket("wss://api.devnet.solana.com"), signal);
    const session = createArtemisSubscriptionSession(host, artemisRpcJsonCodec);
    try {
        const readers = Array.from({ length: 16 }, () => session.subscribe("slotSubscribe", [], { signal }));
        const values = await Promise.all(readers.map(reader => reader.readMany(1)));
        const slot = values[0][0]?.slot;
        check(slot > 0n && values.every(batch => batch[0]?.slot === slot), "Slot mismatch");
        check(session.stats().requestsSent === 1, "Duplicate devnet registration");
        return String(slot);
    } finally {
        session.close();
    }
}

async function run(signal, progress) {
    check(global.HermesInternal, "Hermes is required");
    const elapsed = flags();
    progress("Binary records", "1,000 in " + elapsed + " ms");
    taggedOptions();
    progress("Enums and options", "Passed");
    const deliveries = await fanout();
    progress("Local deliveries", deliveries.toLocaleString() + " / 256 readers");
    const rpc = createArtemisRpc("https://api.devnet.solana.com");
    const options = { abortSignal: signal };
    const genesis = await rpc.getGenesisHash().send(options);
    check(genesis === "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", "Wrong network");
    const payer = createArtemisNoopSigner(await rpc.getSlotLeader().send(options));
    const transfer = artemisSystemProgram().instructions.transferSol({
        source: payer, destination: "So11111111111111111111111111111111111111112", amount: 1000000n
    });
    const message = { version: 0, feePayer: payer, instructions: [transfer] };
    const estimate = createArtemisResourceEstimator({ rpc });
    const result = await estimate(message, options);
    check(result.computeUnitLimit > 0 && result.loadedAccountsDataSizeLimit > 0, "Incomplete simulation");
    progress("Unsigned simulation", result.computeUnitLimit + " CU");
    progress("Loaded accounts", result.loadedAccountsDataSizeLimit + " bytes");
    const ctrl = new AbortController();
    const pending = estimate(message, { abortSignal: ctrl.signal });
    ctrl.abort();
    const aborted = await pending.then(() => false, e => e?.name === "AbortError");
    check(aborted, "Cancellation failed");
    progress("Request cancellation", "Passed");
    progress("Devnet slot", await liveSlot(signal));
}

function App() {
    const [attempt, retry] = React.useReducer(n => n + 1, 0);
    const [state, update] = React.useState("Running");
    const [rows, setRows] = React.useState({});
    React.useEffect(() => {
        const controller = new AbortController();
        let active = true;
        const timeout = setTimeout(() => controller.abort(), 45000);
        const progress = (name, value) => {
            if (active) {
                global.nativeLoggingHook?.("ArtemisCheck " + name + " " + value, 2);
                setRows(previous => ({ ...previous, [name]: value }));
            }
        };
        setRows({});
        update("Running");
        run(controller.signal, progress).then(() => {
            if (active) update("Passed");
        }, e => {
            if (active) update("Failed · " + String(e.message || e).slice(0, 140));
        }).finally(() => clearTimeout(timeout));
        return () => { active = false; clearTimeout(timeout); controller.abort(); };
    }, [attempt]);
    React.useEffect(() => {
        if (state !== "Running") global.nativeLoggingHook?.("ArtemisCheck " + state + " " + JSON.stringify(rows), 2);
    }, [state, rows]);
    return <ScrollView style={styles.root}>
        <StatusBar barStyle="light-content" />
        <View style={styles.page}>
            <Text style={styles.label}>ARTEMIS   /   DEVNET</Text>
            <Text style={styles.title}>Runtime checks</Text>
            <Text style={styles.note}>React Native 0.86.3   ·   Hermes</Text>
            <Text style={[styles.status, state.startsWith("Failed") && styles.error]}>{state}</Text>
            {Object.entries(rows).map(([name, value]) => <View key={name} style={styles.row}>
                <Text style={styles.key}>{name}</Text><Text style={styles.value}>{value}</Text>
            </View>)}
            <Text style={styles.note}>Public devnet RPC. No wallet, signatures or submissions.</Text>
            <Pressable accessibilityRole="button" disabled={state === "Running"} onPress={retry} style={styles.button}>
                <Text style={styles.action}>Run again</Text>
            </Pressable>
        </View>
    </ScrollView>;
}

const styles = StyleSheet.create({
    root: { flex: 1, backgroundColor: "#0b1220" },
    page: { paddingHorizontal: 22, paddingTop: 60, paddingBottom: 48, gap: 14 },
    label: { color: "#8af8c1", letterSpacing: 2, fontWeight: "700", fontSize: 13 },
    title: { color: "white", fontSize: 32, fontWeight: "700" },
    note: { color: "#b4c4d6", fontSize: 15, lineHeight: 22 },
    status: { color: "#8af8c1", fontSize: 20, fontWeight: "600" },
    error: { color: "#ff9a91" },
    row: { flexDirection: "row", justifyContent: "space-between", borderBottomWidth: 1, borderColor: "#22334a", paddingBottom: 14 },
    key: { color: "#cbd9ed", fontSize: 15 },
    value: { color: "white", fontWeight: "600", fontSize: 15 },
    button: { backgroundColor: "#8af8c1", padding: 16, alignItems: "center", borderRadius: 12 },
    action: { color: "#0b1220", fontWeight: "700", fontSize: 16 }
});
AppRegistry.registerComponent("ArtemisCheck", () => App);
