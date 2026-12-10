plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
  id("org.jetbrains.kotlin.plugin.serialization")
}

android {
  namespace = "com.selenus.artemis.wallet.mwa.walletlib"
  compileSdk = 35

  defaultConfig {
    // The shared protocol uses java.util.Base64 (API 26 on Android).
    minSdk = 26
    consumerProguardFiles("consumer-rules.pro")
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  kotlin {
    compilerOptions {
      jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
  }

  testOptions {
    unitTests {
      // `android.net.Uri` resolves through the stub `android.jar` on the
      // unit-test classpath. Returning default values keeps the parser
      // and request-type tests off Robolectric while still exercising
      // every real code path.
      isReturnDefaultValues = true
      isIncludeAndroidResources = true
    }
  }
}

dependencies {
  // The wallet role needs only the shared protocol, not the dapp client.
  api(project(":artemis-mwa-protocol"))
  // ComponentActivity for the wallet-side scheme entry point.
  implementation(libs.androidx.activity.ktx)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.serialization.json)
  implementation(libs.okhttp)

  // Exercise a real client/wallet round trip without shipping the client.
  testImplementation(project(":artemis-wallet-mwa-android"))
  testImplementation("junit:junit:4.13.2")
  testImplementation(libs.kotlinx.coroutines.test)
  testImplementation(libs.mockk)
}
