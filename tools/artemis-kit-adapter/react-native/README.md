# Artemis on React Native Android

This arm64 app stages Artemis Core from the parent directory. Metro resolves the same package exports as a consumer. Hermes runs an optimized bundle with developer support off. React Native and the build tools are dependencies of this private test application only.

Use Node 22.16 or later in the 22 series, JDK 21, Gradle 9.3.0 and Android SDK 36 with NDK 27.1.12297006 and CMake 3.22.1. Set `ANDROID_HOME` and put the SDK platform tools on the path. From this directory with one authorized arm64 device connected, run

```sh
npm ci --ignore-scripts
gradle assembleRelease
adb install -r build/outputs/apk/release/ArtemisCheck-release.apk
adb shell am start -W -n xyz.selenus.artemis.check/.MainActivity
```

The release variant uses the local Android debug certificate. The app is named **Artemis Devnet**. Launching it or tapping **Run again** runs the checks. A completed run shows **Passed** above the results.

* A four-byte record at the end of a larger buffer exercises offset callbacks, packed flags and an untagged absence marker.
* The tagged option check round-trips a sparse enum and verifies the error code for an unknown discriminator.
* A local subscription delivers 1,024 ordered slot notifications to each of 256 independent readers in batches of 32. The check requires zero buffered characters after every batch.
* The app checks the public devnet genesis hash, uses the current slot leader as a placeholder payer, simulates an unsigned transfer and aborts a second estimate.
* A real devnet WebSocket serves 16 readers. They must all receive the same first slot from one registration.

On December 14, 2026 a Seeker running Android 16 and React Native 0.86.3 delivered all 262,144 local values in each of four cold launches. The 1,000 record loop took 55.6, 13.7, 12.8 and 12.6 ms. The first and last launches completed the live checks, including 300 compute units, 374 loaded account bytes, cancellation and slots 533048356 and 533048626. The two middle runs were restarted after ten seconds while live checks were still pending.

The app has no wallet integration or private keys. No transaction is signed or submitted. The public RPC and WebSocket endpoints can time out or rate-limit requests. This is a functional check on a device. The binary loop time excludes startup and rendering. The local replay isolates queue behavior from provider latency.
