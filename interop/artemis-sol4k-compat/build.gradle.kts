// Drop-in source compatibility for `org.sol4k:sol4k`.
// Baseline source surface: sol4k 0.7.0. The 0.9.0 target includes
// transport/header and response-type changes; full conformance is pending.
// Keep the baseline pin until upstream-backed conformance is qualified.
plugins {
    kotlin("multiplatform")
    id("com.android.library")
}

extra["upstream.version"] = "0.7.0"
extra["upstream.target.version"] = "0.9.0"
extra["upstream.repo"] = "https://github.com/sol4k/sol4k"

kotlin {
    jvm()
    androidTarget()

    sourceSets {
        commonMain.dependencies {
            api(project(":artemis-core"))
            api(project(":artemis-rpc"))
            api(project(":artemis-tx"))
            api(project(":artemis-vtx"))
            api(project(":artemis-programs"))
            implementation(libs.kotlinx.coroutines.core)
            implementation(libs.kotlinx.serialization.json)
        }
        jvmTest.dependencies {
            implementation(kotlin("test"))
        }
    }
}

android {
    namespace = "com.selenus.artemis.interop.sol4k"
    compileSdk = libs.versions.android.compileSdk.get().toInt()
    defaultConfig {
        minSdk = libs.versions.android.minSdk.get().toInt()
    }
}
