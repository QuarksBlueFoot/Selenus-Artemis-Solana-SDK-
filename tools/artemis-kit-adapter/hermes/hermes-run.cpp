// Runs one JavaScript file, source or Hermes bytecode, on the Hermes engine
// that ships in React Native, outside any app. It gives the script a clock,
// a line printer, timers and heap figures, and nothing else. It is built as
// a library and entered from ArtemisHermesHost, so Hermes has the Java VM
// its Intl needs.
#include <hermes/hermes.h>
#include <jsi/instrumentation.h>
#include <jsi/jsi.h>
#include <jni.h>

#include <chrono>
#include <cstdio>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using namespace facebook;

static bool readFile(const char *path, std::string &out) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return false;
  std::ostringstream buffer;
  buffer << in.rdbuf();
  out = buffer.str();
  return true;
}

static const char *PRELUDE = R"JS((function () {
  var tasks = [], serial = 0;
  globalThis.setTimeout = function (run, ms) {
    var id = ++serial;
    tasks.push({ id: id, at: __now() + (ms > 0 ? ms : 0), run: run, args: Array.prototype.slice.call(arguments, 2) });
    return id;
  };
  globalThis.clearTimeout = function (id) {
    for (var i = 0; i < tasks.length; i++) if (tasks[i].id === id) { tasks.splice(i, 1); return; }
  };
  globalThis.setImmediate = function (run) {
    var id = ++serial;
    tasks.push({ id: id, at: 0, run: run, args: Array.prototype.slice.call(arguments, 1) });
    return id;
  };
  globalThis.clearImmediate = globalThis.clearTimeout;
  if (typeof globalThis.queueMicrotask !== "function") {
    globalThis.queueMicrotask = function (run) { Promise.resolve().then(run); };
  }
  // Run the task that is due first. Returns -1 when none is left, 0 after
  // running one, and otherwise the milliseconds until the next is due.
  globalThis.__turn = function () {
    if (tasks.length === 0) return -1;
    var best = 0;
    for (var i = 1; i < tasks.length; i++) {
      if (tasks[i].at < tasks[best].at || (tasks[i].at === tasks[best].at && tasks[i].id < tasks[best].id)) best = i;
    }
    var wait = tasks[best].at - __now();
    if (wait > 0) return wait;
    var task = tasks.splice(best, 1)[0];
    task.run.apply(undefined, task.args);
    return 0;
  };
  function line() { return Array.prototype.map.call(arguments, function (each) { return typeof each === "string" ? each : String(each); }).join(" "); }
  var print = function () { __print(line.apply(null, arguments)); };
  globalThis.console = { log: print, info: print, warn: print, error: print, debug: print,
    assert: function (holds) { if (!holds) print("Assertion failed: " + line.apply(null, Array.prototype.slice.call(arguments, 1))); } };
  globalThis.performance = { now: __now };
})();)JS";

static int runMain(int argc, char **argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: ArtemisHermesHost <file.js|file.hbc> [argument...]\n");
    return 2;
  }
  std::string code;
  if (!readFile(argv[1], code)) {
    std::fprintf(stderr, "cannot read %s\n", argv[1]);
    return 2;
  }
  auto runtime = facebook::hermes::makeHermesRuntime(::hermes::vm::RuntimeConfig::Builder().withMicrotaskQueue(true).build());
  auto *root = jsi::castInterface<facebook::hermes::IHermesRootAPI>(facebook::hermes::makeHermesRootAPI());
  jsi::Runtime &rt = *runtime;
  const auto start = std::chrono::steady_clock::now();
  int exitCode = 0;
  try {
    rt.global().setProperty(rt, "__print", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "__print"), 1,
        [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          std::string text = count > 0 ? args[0].toString(rt).utf8(rt) : std::string();
          std::fwrite(text.data(), 1, text.size(), stdout);
          std::fputc('\n', stdout);
          std::fflush(stdout);
          return jsi::Value::undefined();
        }));
    rt.global().setProperty(rt, "__now", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "__now"), 0,
        [start](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
          return jsi::Value(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count());
        }));
    rt.global().setProperty(rt, "__gc", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "__gc"), 0,
        [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
          rt.instrumentation().collectGarbage("requested");
          return jsi::Value::undefined();
        }));
    // Bytes allocated since the runtime started, and bytes live now.
    rt.global().setProperty(rt, "__heap", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "__heap"), 0,
        [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
          auto info = rt.instrumentation().getHeapInfo(false);
          jsi::Object out(rt);
          for (const auto &each : info) out.setProperty(rt, each.first.c_str(), jsi::Value(static_cast<double>(each.second)));
          return out;
        }));
    jsi::Array arguments(rt, static_cast<size_t>(argc - 2));
    for (int i = 2; i < argc; i++) arguments.setValueAtIndex(rt, static_cast<size_t>(i - 2), jsi::String::createFromUtf8(rt, argv[i]));
    rt.global().setProperty(rt, "__arguments", std::move(arguments));
    rt.global().setProperty(rt, "__bytecode", jsi::Value(root->isHermesBytecode(
        reinterpret_cast<const uint8_t *>(code.data()), code.size())));
    rt.global().setProperty(rt, "__bytecodeVersion", jsi::Value(static_cast<double>(root->getBytecodeVersion())));

    rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(PRELUDE), "prelude.js");
    rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(std::move(code)), argv[1]);
    rt.drainMicrotasks();
    jsi::Function turn = rt.global().getPropertyAsFunction(rt, "__turn");
    for (;;) {
      const double wait = turn.call(rt).asNumber();
      rt.drainMicrotasks();
      if (wait < 0) break;
      if (wait > 0) std::this_thread::sleep_for(std::chrono::duration<double, std::milli>(wait < 20 ? wait : 20));
    }
    jsi::Value asked = rt.global().getProperty(rt, "__exitCode");
    if (asked.isNumber()) exitCode = static_cast<int>(asked.asNumber());
  } catch (const jsi::JSError &error) {
    std::fprintf(stderr, "Uncaught %s\n%s\n", error.getMessage().c_str(), error.getStack().c_str());
    exitCode = 1;
  } catch (const std::exception &error) {
    std::fprintf(stderr, "Error: %s\n", error.what());
    exitCode = 1;
  }
  return exitCode;
}

// Entered from ArtemisHermesHost.main, on a thread the Java VM already knows.
extern "C" JNIEXPORT jint JNICALL Java_ArtemisHermesHost_run(JNIEnv *env, jclass, jobjectArray arguments) {
  std::vector<std::string> held{"hermes-host"};
  const jsize count = env->GetArrayLength(arguments);
  for (jsize i = 0; i < count; i++) {
    auto text = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
    const char *chars = env->GetStringUTFChars(text, nullptr);
    held.emplace_back(chars);
    env->ReleaseStringUTFChars(text, chars);
    env->DeleteLocalRef(text);
  }
  std::vector<char *> argv;
  for (auto &each : held) argv.push_back(each.data());
  return runMain(static_cast<int>(argv.size()), argv.data());
}
