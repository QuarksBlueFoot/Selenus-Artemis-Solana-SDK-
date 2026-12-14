// What a React Native application using Kit has to provide on this engine.
// Hermes has TextEncoder and no TextDecoder. The polyfill package Kit names
// installs itself only where TextEncoder is missing too, so its decoder is
// taken from the file a browser or React Native bundle resolves to, with
// TextEncoder out of sight while that file runs.
const TextEncoderOfEngine = globalThis.TextEncoder;
if (typeof globalThis.TextDecoder === "undefined") {
    // React Native names the global object `global`, which is where the polyfill looks.
    if (typeof globalThis.global === "undefined") globalThis.global = globalThis;
    globalThis.TextEncoder = undefined;
    require("fastestsmallesttextencoderdecoder/EncoderDecoderTogether.min.js");
    if (typeof globalThis.TextDecoder !== "function") throw new Error("The text polyfill did not install");
    globalThis.TextEncoder = TextEncoderOfEngine;
    globalThis.__kitTextPolyfill = true;
}
