# Artemis Core on Hermes, on a device

This folder runs the test files and benchmarks of `tools/artemis-kit-adapter` on Hermes, the JavaScript engine of React Native, on a connected Android device. It is not part of CI: it needs a device, an Android SDK with an NDK, and a JDK.

It exists because desktop Node says little about a phone. Hermes has no optimizing compiler, its `BigInt` arithmetic is slow, and it lacks `TextDecoder`, `AbortController`, `URL`, `fetch` and `crypto`. A React Native application gets some of these from React Native as partial polyfills. Code that is correct and fast on Node can be neither there.

## What runs, and how

`build.mjs` prepares a file the way a React Native release build does: one bundle resolved with the `react-native` condition, React Native's Babel preset with its Hermes profile, then `hermesc -O` to bytecode. The versions are pinned in `package.json` (React Native 0.86.3, Hermes 250829098.0.17, Kit 8.6.0).

`hermes-run.cpp` is a small host for the Hermes library that React Native ships. It gives a script a clock, a line printer, timers and heap figures. `ArtemisHermesHost.java` starts it inside a Java VM with `app_process`, because Hermes on Android reaches `Intl` through JNI.

`harness/` stands in for the parts of Node the test files use (`node:test`, `node:assert` and a few others). Tests that need Node itself stay on the desk: `signers` and `keys` (Node's crypto as the reference), `text-runtime` and `binary-collections` (Node's `vm`), and the packaging checks. `keys-engine` covers the key code on the device against a digest computed on Node.

With `--kit`, a benchmark bundle includes Kit's React Native build and the `TextDecoder` polyfill a Kit application has to install on Hermes. It also includes `@noble/post-quantum`, which the typed signers benchmark sets beside Artemis because Kit has no ML-DSA.

## Use

```bash
export ANDROID_HOME=/path/to/Android/Sdk      # optional when adb is on PATH from that SDK
bash hermes/device.sh prepare                 # download the pinned engine, build the host, push it
bash hermes/device.sh test                    # every test file that can run on the device
bash hermes/device.sh test plans realtime     # or the ones named
bash hermes/device.sh bench transaction --kit # prints the path of the JSON it wrote
bash hermes/device.sh bench plans --kit --only "sequence of 200 transfers" --rounds 5
bash hermes/device.sh clean                   # remove the folder from the device
```

`prepare` downloads four pinned artifacts from Maven Central and checks their SHA-256. Nothing is installed on the device: files go to `/data/local/tmp/artemis-hermes` and run as the shell user. The device must be arm64.

`text` compares Base58 with a `BigInt` reference, and that reference takes about ten minutes on a phone. `SUITE_TIMEOUT` and `BENCH_TIMEOUT` set the limits in seconds.

Arguments after the benchmark's name go to the benchmark; none may contain a comma. `bench-errors.cjs` takes `--production` to run Kit as its production build, which is the one a release application runs. `bench-plans.cjs` needs `--only`: with all six workloads Kit's side did not finish in 40 minutes on the Seeker.

## Reading the results

A benchmark asserts that Artemis and Kit return the same result before it times anything. It prints the battery temperature before and after; a phone slows down when warm, so let it rest between runs and keep it off a charger that heats it.

A shell process is not an application. There is no React Native bridge, no UI thread competing for the processor, and the scheduler may place the process on different cores than a foreground app. The numbers compare two libraries on the same engine, device and process; they are not a prediction of an application's frame times.

## Recorded results

`results/` holds the raw output of the benchmarks run on the phone from December 14 to 18, 2026: a Solana Mobile Seeker (MediaTek MT6878, Android 16), Hermes 250829098.0.17, on USB power, with the battery between 21 and 34 °C across the runs. `resources` uses a fixed in-memory simulation response on both sides to measure local processing. `rpc-api` needs `@solana/rpc-spec-types` beside Kit, which this harness bundles; `keys` has no Kit side, because Kit signs through WebCrypto and Hermes has none. On December 14 the first layout run had Kit faster at encoding a record of raw keys, before layouts of one width gained a single-walk encode. `seeker-bench-errors.json` and `seeker-bench-errors-production.json` are from December 16, 2026, with the battery at 23 to 26 °C: `bench-errors.cjs` beside Kit's development build and beside its production build. They too are a second run, taken after the first showed where an error's time went on this engine. The transaction, Base58, layout, RPC API, introspection and lookup table files were taken again on December 16 and 17, 2026, with the battery at 29 to 34 °C, after the 32-byte address conversion was written out for this engine, and `seeker-bench-programs.json` is from the same days; it has no Kit side, because the harness does not bundle the generated program packages. `seeker-bench-keys.json` is from the evening of December 17, 2026, with the battery at 26 to 27 °C, after the key code was reworked for this engine; under `earlier` it keeps the December 14 run and a run of that morning's code taken the same evening. `seeker-bench-grind-latency.json` gained the same evening's search as its last block. `seeker-bench-sysvars.json` and `seeker-bench-promises.json` are from December 18, 2026, with the battery at 22 °C, from bundles that run strict; the bundles of the other files ran the benchmark file and Kit's modules in sloppy mode. In `seeker-bench-promises.json` the signal is the `abort-controller` package that React Native installs as `AbortController`. The figures are tabulated in the [adapter guide](../README.md#measured-on-a-phone-hermes-on-a-solana-seeker).
