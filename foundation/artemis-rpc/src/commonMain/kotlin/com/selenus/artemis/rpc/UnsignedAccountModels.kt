package com.selenus.artemis.rpc

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.WireView
import kotlinx.serialization.json.*

/** A legacy signed numeric result cannot represent the wire value. */
class RpcUnsignedRangeException(val field: String, val unsignedValue: ULong) :
    RpcException("$field exceeds signed Long range; use the unsigned RPC API")

internal fun ULong.checkedRpcLong(field: String): Long {
    if (this > Long.MAX_VALUE.toULong()) throw RpcUnsignedRangeException(field, this)
    return toLong()
}

/** Solana emits integer JSON numbers, and decimal strings for raw token amounts. */
internal fun readRpcU64(value: JsonElement?, field: String, stringAllowed: Boolean = false): ULong {
    val primitive = value as? JsonPrimitive
        ?: throw RpcProtocolException("Missing or invalid unsigned field: $field")
    val decimal = primitive.content
    if (primitive is JsonNull || (primitive.isString && !stringAllowed) ||
        decimal.isEmpty() || decimal.length > 20 || decimal.any { it !in '0'..'9' }) {
        throw RpcProtocolException("Invalid unsigned integer: $field")
    }
    return decimal.toULongOrNull() ?: throw RpcProtocolException("Unsigned integer out of range: $field")
}

internal fun JsonObject.accountValueOrNull(): JsonObject? = when (val value = this["value"]) {
    JsonNull -> null
    is JsonObject -> value
    else -> throw RpcProtocolException("Missing or invalid account value")
}

private fun JsonElement?.requiredString(field: String): String {
    val primitive = this as? JsonPrimitive
    if (primitive == null || !primitive.isString) throw RpcProtocolException("Missing or invalid string: $field")
    return primitive.content
}

private fun JsonElement?.requiredBool(field: String): Boolean {
    val primitive = this as? JsonPrimitive
    if (primitive == null || primitive.isString) throw RpcProtocolException("Invalid boolean: $field")
    return primitive.booleanOrNull ?: throw RpcProtocolException("Invalid boolean: $field")
}

private fun JsonElement?.publicKey(field: String): Pubkey {
    val encoded = requiredString(field)
    if (encoded.length !in 32..44) throw RpcProtocolException("Invalid public key: $field")
    return try {
        Pubkey.fromBase58(encoded)
    } catch (_: IllegalArgumentException) {
        throw RpcProtocolException("Invalid public key: $field")
    }
}

private fun JsonElement?.optionalKey(field: String): Pubkey? =
    if (this == null || this is JsonNull) null else publicKey(field)

internal fun decodeRpcAccountData(data: JsonElement?): ByteArray {
    val encoded: String
    val encoding: String
    when (data) {
        is JsonArray -> {
            if (data.size != 2) throw RpcProtocolException("Invalid encoded account data tuple")
            encoded = data[0].requiredString("data")
            encoding = data[1].requiredString("encoding")
        }
        is JsonPrimitive -> {
            encoded = data.requiredString("data")
            encoding = "base58"
        }
        else -> throw RpcProtocolException("Expected encoded account data")
    }
    return try {
        when (encoding) {
            "base58" -> Base58.decode(encoded)
            "base64" -> PlatformBase64.decode(encoded)
            else -> throw RpcProtocolException("Unsupported account data encoding: $encoding")
        }
    } catch (_: IllegalArgumentException) {
        throw RpcProtocolException("Malformed encoded account bytes")
    }
}

/** Complete unsigned values from getAccountInfo or getMultipleAccounts. */
data class UnsignedAccountInfo(
    val owner: Pubkey,
    val lamports: ULong,
    val data: ByteArray,
    val executable: Boolean,
    val rentEpoch: ULong,
    val space: ULong?
) {
    fun dataView(): WireView = WireView.borrow(data)

    /** The historical rentEpoch Long stores raw u64 bits; balances never wrap. */
    fun toLegacy(): AccountInfo = AccountInfo(owner, lamports.checkedRpcLong("lamports"),
        data, executable, rentEpoch.toLong())

    override fun equals(other: Any?): Boolean = this === other ||
        (other is UnsignedAccountInfo && owner == other.owner && lamports == other.lamports &&
            executable == other.executable && rentEpoch == other.rentEpoch && space == other.space &&
            data.contentEquals(other.data))

    override fun hashCode(): Int {
        var hash = owner.hashCode()
        hash = 31 * hash + lamports.hashCode()
        hash = 31 * hash + executable.hashCode()
        hash = 31 * hash + rentEpoch.hashCode()
        hash = 31 * hash + space.hashCode()
        return 31 * hash + data.contentHashCode()
    }

    companion object {
        fun fromJson(json: JsonObject): UnsignedAccountInfo? =
            json.accountValueOrNull()?.let(::fromAccountObject)

        fun fromAccountObject(obj: JsonObject): UnsignedAccountInfo = UnsignedAccountInfo(
            owner = obj["owner"].publicKey("owner"),
            lamports = readRpcU64(obj["lamports"], "lamports"),
            data = decodeRpcAccountData(obj["data"]),
            executable = obj["executable"].requiredBool("executable"),
            rentEpoch = readRpcU64(obj["rentEpoch"], "rentEpoch"),
            space = obj["space"]?.takeUnless { it is JsonNull }?.let { readRpcU64(it, "space") }
        )
    }
}

private fun parsedTokenInfo(json: JsonObject, expectedType: String): JsonObject? {
    val value = json.accountValueOrNull() ?: return null
    val data = value["data"]
    if (data is JsonArray) return null // RPC fell back to binary data.
    val parsed = (data as? JsonObject)?.get("parsed") as? JsonObject
        ?: throw RpcProtocolException("Invalid parsed token data")
    if (parsed["type"] != null && parsed["type"].requiredString("type") != expectedType) return null
    return parsed["info"] as? JsonObject ?: throw RpcProtocolException("Missing parsed token info")
}

private fun decimalPlaces(value: JsonElement?): Int {
    val decimals = readRpcU64(value, "decimals")
    if (decimals > 255uL) throw RpcProtocolException("Token decimals out of range")
    return decimals.toInt()
}

data class UnsignedTokenAccountInfo(
    val mint: Pubkey,
    val owner: Pubkey,
    val amount: ULong,
    val decimals: Int,
    val delegate: Pubkey?,
    val delegatedAmount: ULong,
    val state: String,
    val isNative: Boolean,
    val closeAuthority: Pubkey?
) {
    fun toLegacy(): TokenAccountInfo = TokenAccountInfo(mint, owner, amount.checkedRpcLong("amount"),
        decimals, delegate, delegatedAmount.checkedRpcLong("delegatedAmount"), state, isNative, closeAuthority)

    companion object {
        fun fromParsedJson(json: JsonObject): UnsignedTokenAccountInfo? {
            val info = parsedTokenInfo(json, "account") ?: return null
            val amount = info["tokenAmount"] as? JsonObject
                ?: throw RpcProtocolException("Missing token amount")
            val delegate = info["delegate"].optionalKey("delegate")
            val delegated = info["delegatedAmount"]
            val delegatedAmount = if ((delegated == null || delegated is JsonNull) && delegate == null) 0uL
                else readRpcU64((delegated as? JsonObject)?.get("amount"), "delegatedAmount", stringAllowed = true)
            val state = info["state"].requiredString("state")
            if (state !in setOf("uninitialized", "initialized", "frozen")) throw RpcProtocolException("Invalid token state")
            return UnsignedTokenAccountInfo(
                mint = info["mint"].publicKey("mint"),
                owner = info["owner"].publicKey("owner"),
                amount = readRpcU64(amount["amount"], "amount", stringAllowed = true),
                decimals = decimalPlaces(amount["decimals"]),
                delegate = delegate,
                delegatedAmount = delegatedAmount,
                state = state,
                isNative = info["isNative"].requiredBool("isNative"),
                closeAuthority = info["closeAuthority"].optionalKey("closeAuthority")
            )
        }
    }
}

data class UnsignedMintInfo(
    val mintAuthority: Pubkey?,
    val supply: ULong,
    val decimals: Int,
    val isInitialized: Boolean,
    val freezeAuthority: Pubkey?
) {
    fun toLegacy(): MintInfo = MintInfo(mintAuthority, supply.checkedRpcLong("supply"),
        decimals, isInitialized, freezeAuthority)

    companion object {
        fun fromParsedJson(json: JsonObject): UnsignedMintInfo? {
            val info = parsedTokenInfo(json, "mint") ?: return null
            return UnsignedMintInfo(
                mintAuthority = info["mintAuthority"].optionalKey("mintAuthority"),
                supply = readRpcU64(info["supply"], "supply", stringAllowed = true),
                decimals = decimalPlaces(info["decimals"]),
                isInitialized = info["isInitialized"].requiredBool("isInitialized"),
                freezeAuthority = info["freezeAuthority"].optionalKey("freezeAuthority")
            )
        }
    }
}
