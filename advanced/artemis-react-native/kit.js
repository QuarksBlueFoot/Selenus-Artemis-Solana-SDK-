"use strict";

const core = require("./kit-core.js");

function nativeBridge() {
    const bridge = require("react-native").NativeModules.ArtemisModule;
    if (!bridge || typeof bridge.signCompiledMessages !== "function") {
        throw new Error("Artemis Android compiled-message signing is unavailable");
    }
    return bridge;
}

function createArtemisKitPartialSigner(address, bridge = nativeBridge()) {
    return core.createArtemisKitPartialSigner(address, bridge);
}

function createArtemisKitSendingSigner(address, bridge = nativeBridge()) {
    return core.createArtemisKitSendingSigner(address, bridge);
}

module.exports = {
    createArtemisKitPartialSigner,
    createArtemisKitSendingSigner,
    ArtemisKitSubmissionError: core.ArtemisKitSubmissionError,
};
