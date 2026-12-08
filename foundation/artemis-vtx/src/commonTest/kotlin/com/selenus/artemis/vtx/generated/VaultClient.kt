package com.selenus.artemis.vtx.generated

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.WireView
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction

private val PROGRAM_BYTES = Pubkey.fromBase58("11111111111111111111111111111112").bytes.copyOf()
const val VaultSchemaSha256 = "ec2b2f584d34de5cc199a896d1c3939b13bd0fd542e7659115002d421852b975"

private fun writeLe(data: ByteArray, offset: Int, width: Int, value: ULong) {
    for (i in 0 until width) data[offset + i] = (value shr (i * 8)).toByte()
}

class VaultStateAccountView private constructor(private val __wire: WireView) {
    val `discriminator`: UByte get() = __wire.u8(0).toUByte()
    val `version`: UByte get() = __wire.u8(1).toUByte()
    val `flags`: UShort get() = __wire.u16(2).toUShort()
    val `layoutId`: WireView get() = __wire.slice(4, 8)
    val `schemaEpoch`: UInt get() = __wire.u32(12)
    val `amount`: ULong get() = __wire.u64(16)
    val `authority`: WireView get() = __wire.slice(24, 32)
    val `active`: Boolean get() = __wire.bool(56)

    companion object {
        const val SIZE: Int = 57
        fun open(owner: Pubkey, data: ByteArray): VaultStateAccountView {
            require(owner.bytes.contentEquals(PROGRAM_BYTES)) { "Unexpected account owner" }
            require(data.size == SIZE) { "Unexpected account size" }
            val view = WireView.borrow(data)
            require(view.u8(0) == 7) { "Account discriminator mismatch" }
            require(view.u8(1) == 1) { "Account discriminator mismatch" }
            require(view.u8(4) == 1) { "Account discriminator mismatch" }
            require(view.u8(5) == 2) { "Account discriminator mismatch" }
            require(view.u8(6) == 3) { "Account discriminator mismatch" }
            require(view.u8(7) == 4) { "Account discriminator mismatch" }
            require(view.u8(8) == 5) { "Account discriminator mismatch" }
            require(view.u8(9) == 6) { "Account discriminator mismatch" }
            require(view.u8(10) == 7) { "Account discriminator mismatch" }
            require(view.u8(11) == 8) { "Account discriminator mismatch" }
            return VaultStateAccountView(view)
        }
    }
}

fun buildDeposit(`vault`: Pubkey, `authority`: Pubkey, `amount`: ULong, `memo`: ByteArray, `active`: Boolean): Instruction {
    val __data = ByteArray(14)
    __data[0] = 7
    __data[1] = -1
    writeLe(__data, 2, 8, `amount`.toULong())
    require(`memo`.size == 3) { "Invalid memo byte width" }
    `memo`.copyInto(__data, 10)
    __data[13] = if (`active`) 1 else 0
    return Instruction(Pubkey(PROGRAM_BYTES.copyOf()), listOf(
            AccountMeta(`vault`, false, true),
            AccountMeta(`authority`, true, false),
            AccountMeta(Pubkey.fromBase58("11111111111111111111111111111111"), false, false)
    ), __data)
}
