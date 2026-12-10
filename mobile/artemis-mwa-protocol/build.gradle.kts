plugins {
    `java-library`
    kotlin("jvm")
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    // Channel is part of MwaTransport's public contract.
    api(libs.kotlinx.coroutines.core)
    testImplementation("junit:junit:4.13.2")
}
