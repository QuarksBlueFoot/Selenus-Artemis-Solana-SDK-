package com.selenus.artemis.privacy

internal fun hex(value: String): ByteArray {
    require(value.length % 2 == 0) { "odd-length hex" }
    return ByteArray(value.length / 2) { value.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}

internal fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

/** A fixed, non-secret test seed: 32 copies of [n]. */
internal fun testSeed(n: Int): ByteArray = ByteArray(32) { n.toByte() }
