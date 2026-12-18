#!/usr/bin/env bash
# Run Artemis Core's tests and benchmarks on Hermes on a connected Android device.
#
#   device.sh prepare               build the runner and put it on the device
#   device.sh test [name...]        run test files (default: every one that can run there)
#   device.sh bench <name> [--kit] [argument...]
#                                   run bench-<name>.cjs, with Kit beside it when --kit is given; further
#                                   arguments go to the benchmark, and none may contain a comma
#   device.sh clean                 remove everything this script put on the device
#
# Nothing is installed on the device. Files go to a folder under /data/local/tmp and run as the shell user.
# Needs: adb with one device attached (or ANDROID_SERIAL), Node 22 or later, curl, unzip, a JDK (JAVA_HOME or
# javac on PATH), and an Android SDK (ANDROID_HOME) with an NDK, build tools and one platform.
set -euo pipefail

# Under Git Bash, paths are given in the drive-letter form that both the shell and Windows programs accept.
native() { if command -v cygpath > /dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
adapter="$(dirname "$here")"
work="$here/.work"
remote=/data/local/tmp/artemis-hermes
maven=https://repo1.maven.org/maven2

# The engine and its companions exactly as React Native 0.86.3 ships them.
artifacts=(
  "hermes.aar com/facebook/hermes/hermes-android/250829098.0.17/hermes-android-250829098.0.17-release.aar 6fb440b29aadb5925bed1109338da61623c54c3508020bb2cecebcaaa80e53b8"
  "react.aar com/facebook/react/react-android/0.86.3/react-android-0.86.3-release.aar 59b66e453d8775a54df66a321c0d5002b98716d68c4bd9edb8e64d7110ff8d28"
  "fbjni.aar com/facebook/fbjni/fbjni/0.7.0/fbjni-0.7.0.aar 7e319ae110ac5e5ef18904170aea5c3e753e915d196699d7fd39d36c8e1dfe36"
  "nativeloader.jar com/facebook/soloader/nativeloader/0.12.1/nativeloader-0.12.1.jar 971ded86009c0ac56fb2275e128f852e7dcbc41a40cd799688f8a1aebde5195d"
)
# Test files that need Node itself (its crypto, its vm, the file system or an installed package) stay on the desk.
suites=(address accounts amounts binary binary-bits binary-dependent binary-forms codama confirmation introspection keys-engine kit-transaction legacy
  lookup-tables offchain plans programs reactive realtime resources rpc-api solana-programs text typed-signers v1 v1-budget v1-capability v1-inspect v1-prepared webcrypto errors client
  promises sysvars)

fail() { echo "device.sh: $*" >&2; exit 1; }
# Git Bash rewrites arguments that look like paths; device paths must reach adb as written.
adb_() { MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' adb "$@"; }
on_device() { adb_ shell "$1" | tr -d '\r'; }
push() { adb_ push "$1" "$remote/" > /dev/null 2>&1 || fail "could not copy $1 to the device"; }
sha256() { if command -v sha256sum > /dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
newest() { ls -d "$1"/*/ 2> /dev/null | sort -V | tail -1 | sed 's#/$##'; }

sdk() {
  local root="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  # Without either, the SDK is taken to be the folder adb's platform-tools sits in.
  [ -n "$root" ] || root="$(dirname "$(dirname "$(command -v adb)")")"
  [ -d "$root/platforms" ] || fail "set ANDROID_HOME to the Android SDK"
  native "$root"
}

tools() {
  [ -d "$here/node_modules/esbuild" ] || (cd "$here" && npm ci --ignore-scripts --no-audit --no-fund)
}

describe() {
  local model chip release
  model="$(on_device 'echo $(getprop ro.product.manufacturer) $(getprop ro.product.model)')"
  chip="$(on_device 'echo $(getprop ro.soc.manufacturer) $(getprop ro.soc.model)')"
  release="$(on_device 'getprop ro.build.version.release')"
  echo "$model, ${chip:-unknown chip}, Android $release"
}

run() { # <file on the device> <seconds>
  on_device "cd $remote && CLASSPATH=$remote/host.dex LD_LIBRARY_PATH=$remote timeout $2 app_process /data/local/tmp ArtemisHermesHost $1; echo \"exit \$?\""
}

prepare() {
  local abi root ndk host clang platform buildtools javac d8 jar entry name url sum
  abi="$(on_device 'getprop ro.product.cpu.abi')"
  [ "$abi" = arm64-v8a ] || fail "the device reports $abi; this runner is built for arm64-v8a"
  root="$(sdk)"
  ndk="$(native "${ANDROID_NDK_HOME:-$(newest "$root/ndk")}")"
  [ -d "$ndk" ] || fail "no NDK under $root/ndk; set ANDROID_NDK_HOME"
  case "$(uname -s)" in
    Linux) host=linux-x86_64 ;;
    Darwin) host=darwin-x86_64 ;;
    *) host=windows-x86_64 ;;
  esac
  clang="$ndk/toolchains/llvm/prebuilt/$host/bin/clang++"
  [ -e "$clang" ] || clang="$clang.exe"
  [ -e "$clang" ] || fail "no clang++ in $ndk"
  platform="$(newest "$root/platforms")/android.jar"
  [ -e "$platform" ] || fail "no platform under $root/platforms"
  buildtools="$(newest "$root/build-tools")"
  d8="$buildtools/d8"
  [ -e "$d8" ] || d8="$d8.bat"
  [ -e "$d8" ] || fail "no d8 under $root/build-tools"
  javac="${JAVA_HOME:+$(native "$JAVA_HOME")/bin/}javac"
  jar="${JAVA_HOME:+$(native "$JAVA_HOME")/bin/}jar"
  tools

  mkdir -p "$work/artifacts" "$work/device" "$work/classes" "$work/out"
  for entry in "${artifacts[@]}"; do
    read -r name url sum <<< "$entry"
    [ -e "$work/artifacts/$name" ] || curl -fsSL -o "$work/artifacts/$name" "$maven/$url"
    [ "$(sha256 "$work/artifacts/$name")" = "$sum" ] || fail "$name is not the pinned file; delete $work/artifacts and try again"
  done
  for name in hermes react fbjni; do
    [ ! -e "$work/$name/extracted" ] || continue
    rm -rf "$work/$name" && mkdir -p "$work/$name"
    # Some unzip builds stop "*" at a folder; "**" crosses folders in those and is the same as "*" in the others.
    unzip -q -o "$work/artifacts/$name.aar" "classes.jar" "jni/arm64-v8a/*" "prefab/modules/*/include/**" -d "$work/$name" 2> /dev/null || true
    touch "$work/$name/extracted"
  done
  cp "$work/hermes/jni/arm64-v8a/libhermesvm.so" "$work/device/"
  cp "$work/react/jni/arm64-v8a/libjsi.so" "$work/react/jni/arm64-v8a/libfbjni.so" "$work/react/jni/arm64-v8a/libc++_shared.so" "$work/device/"

  "$clang" --target=aarch64-linux-android24 -std=c++20 -O2 -fPIC -shared -fexceptions -frtti \
    -I"$work/hermes/prefab/modules/hermesvm/include" -I"$work/react/prefab/modules/jsi/include" \
    "$here/hermes-run.cpp" -L"$work/device" -lhermesvm -ljsi -llog -o "$work/device/libhermes-host.so"

  local separator=":"
  case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) separator=";" ;; esac
  rm -rf "$work/classes" && mkdir -p "$work/classes"
  "$javac" -source 11 -target 11 -Xlint:-options -cp "$platform$separator$work/artifacts/nativeloader.jar" -d "$work/classes" "$here/ArtemisHermesHost.java"
  (cd "$work/classes" && "$jar" cf ../host.jar .)
  "$d8" --min-api 24 --lib "$platform" --output "$work/device" "$work/host.jar" "$work/fbjni/classes.jar" "$work/hermes/classes.jar" "$work/artifacts/nativeloader.jar"
  mv "$work/device/classes.dex" "$work/device/host.dex"

  on_device "mkdir -p $remote" > /dev/null
  for name in "$work"/device/*; do push "$name"; done
  echo "ready on $(describe): $remote"
}

ready() {
  [ "$(on_device "ls $remote/host.dex 2> /dev/null")" = "$remote/host.dex" ] || fail "run 'device.sh prepare' first"
  tools
  mkdir -p "$work/out"
}

tests() {
  local name failed=0 log
  ready
  [ $# -gt 0 ] || set -- "${suites[@]}"
  for name in "$@"; do
    echo "=== $name"
    log="$work/out/$name.device.log"
    if ! node "$here/build.mjs" "$adapter/$name.contract.cjs" "$work/out" > "$work/out/$name.build.log" 2>&1; then
      echo "could not be bundled; see $work/out/$name.build.log"; failed=1; continue
    fi
    push "$work/out/$name.contract.hbc"
    run "$name.contract.hbc" "${SUITE_TIMEOUT:-1800}" > "$log" 2>&1 || true
    # What is not a passing test: failures with their traces, the totals and the exit status.
    grep -v "^ok - " "$log" | cut -c1-400 | sed -n '1,40p'
    grep -q "^exit 0$" "$log" || failed=1
  done
  [ "$failed" = 0 ] || fail "at least one test file failed on the device"
}

bench() {
  local name="${1:-}" kit="" given="" out argument
  [ -n "$name" ] || fail "name a benchmark: device.sh bench transaction --kit"
  name="bench-${name#bench-}"
  [ -e "$adapter/$name.cjs" ] || fail "no $name.cjs"
  shift
  # The benchmark files take Kit as "--kit <installed folder>"; in the bundle the folder is only a name.
  for argument in "$@"; do
    if [ "$argument" = --kit ]; then kit=--kit; argument="--kit,bundled"; fi
    given="${given:+$given,}$argument"
  done
  ready
  node "$here/build.mjs" "$adapter/$name.cjs" "$work/out" $kit "--argv=$given" "--device=$(describe)" > "$work/out/$name.build.log" 2>&1 ||
    fail "could not be bundled; see $work/out/$name.build.log"
  push "$work/out/$name.hbc"
  out="$work/out/$name.device.json"
  echo "battery before: $(on_device "dumpsys battery | grep -E 'temperature|level'" | tr -s ' \n' ' ')" >&2
  run "$name.hbc" "${BENCH_TIMEOUT:-3600}" > "$out.log" 2>&1 || true
  echo "battery after: $(on_device "dumpsys battery | grep -E 'temperature|level'" | tr -s ' \n' ' ')" >&2
  grep -q "^exit 0$" "$out.log" || { tail -5 "$out.log" >&2; fail "$name did not finish; see $out.log"; }
  # The result is the benchmark's JSON alone, without the exit line.
  grep -v "^exit 0$" "$out.log" > "$out" && rm "$out.log"
  echo "$out"
}

case "${1:-}" in
  prepare) prepare ;;
  test) shift; tests "$@" ;;
  bench) shift; bench "$@" ;;
  clean) on_device "rm -rf $remote" > /dev/null; echo "removed $remote" ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
