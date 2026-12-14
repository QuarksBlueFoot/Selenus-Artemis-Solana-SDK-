#include <DefaultTurboModuleManagerDelegate.h>
#include <FBReactNativeSpec.h>
#include <fbjni/fbjni.h>

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
    return facebook::jni::initialize(vm, [] {
        using namespace facebook::react;
        DefaultTurboModuleManagerDelegate::javaModuleProvider = FBReactNativeSpec_ModuleProvider;
    });
}
