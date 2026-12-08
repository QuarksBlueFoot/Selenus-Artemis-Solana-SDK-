#!/usr/bin/env python3
"""Render a selected fixed-width Codama 1.x surface into native Artemis Kotlin."""
import argparse
import hashlib
import json
import re
from pathlib import Path


class SchemaError(ValueError):
    pass


def require(ok, message):
    if not ok:
        raise SchemaError(message)


def name(value):
    require(isinstance(value, str) and re.fullmatch(r"[a-z][A-Za-z0-9]*", value),
            f"Expected a camelCase identifier: {value!r}")
    return value


def ident(value):
    return chr(96) + name(value) + chr(96)


def pascal(value):
    value = name(value)
    return value[0].upper() + value[1:]


def integer(value, maximum, label):
    require(type(value) is int and 0 <= value <= maximum, f"Invalid {label}")
    return value


def nodes(obj, key):
    result = obj.get(key, [])
    require(isinstance(result, list) and all(isinstance(x, dict) for x in result), f"Invalid {key}")
    return result


def check_kind(node, kind):
    require(isinstance(node, dict) and node.get("kind") == kind, f"Expected {kind}")


def address(value):
    alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    require(isinstance(value, str) and 32 <= len(value) <= 44, "Invalid public key")
    result = 0
    for char in value:
        require(char in alphabet, "Invalid public key")
        result = result * 58 + alphabet.index(char)
    leading = len(value) - len(value.lstrip("1"))
    require(leading + (result.bit_length() + 7) // 8 == 32, "Public key must decode to 32 bytes")
    return value


# (wire width, Kotlin argument type, view getter suffix)
NUMBERS = {
    "u8": (1, "UByte", "u8({o}).toUByte()"),
    "u16": (2, "UShort", "u16({o}).toUShort()"),
    "u32": (4, "UInt", "u32({o})"),
    "u64": (8, "ULong", "u64({o})"),
    "i8": (1, "Byte", "get({o})"),
    "i16": (2, "Short", "u16({o}).toShort()"),
    "i32": (4, "Int", "u32({o}).toInt()"),
    "i64": (8, "Long", "i64({o})"),
}
MAX_SIZE = 10 * 1024 * 1024
PACKAGE_KEYWORDS = set("as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while".split())


def wire_type(node):
    require(isinstance(node, dict), "Missing wire type")
    kind = node.get("kind")
    require(not node.get("transforms") and not node.get("plugins"), "Unsupported wire type transform")
    if kind == "numberTypeNode":
        fmt = node.get("format")
        require(fmt in NUMBERS and node.get("endian", "le") == "le", "Unsupported number encoding")
        width, kt, getter = NUMBERS[fmt]
        return fmt, width, kt, getter
    if kind == "booleanTypeNode":
        size = node.get("size", {"kind": "numberTypeNode", "format": "u8"})
        require(isinstance(size, dict) and size.get("kind") == "numberTypeNode" and wire_type(size)[0] == "u8", "Unsupported boolean encoding")
        return "bool", 1, "Boolean", "bool({o})"
    if kind == "publicKeyTypeNode":
        return "key", 32, "Pubkey", "slice({o}, 32)"
    if kind == "fixedSizeTypeNode" and node.get("type") == {"kind": "bytesTypeNode"}:
        width = integer(node.get("size"), MAX_SIZE, "fixed byte width")
        return "bytes", width, "ByteArray", "slice({o}, " + str(width) + ")"
    raise SchemaError(f"Unsupported wire type: {kind}")


def constant(node, fmt, width):
    require(isinstance(node, dict), "Missing constant value")
    require(0 < width <= 64, "Unsupported constant width")
    if fmt == "bool":
        check_kind(node, "booleanValueNode")
        value = node.get("boolean")
        require(type(value) is bool, "Invalid boolean constant")
        return bytes([int(value)])
    if fmt in NUMBERS:
        check_kind(node, "numberValueNode")
        value = node.get("number")
        require(type(value) is int, "Non-integer numeric constant")
        try:
            return value.to_bytes(width, "little", signed=fmt.startswith("i"))
        except OverflowError as exc:
            raise SchemaError("Numeric constant does not fit its type") from exc
    require(fmt == "bytes" and node.get("kind") == "bytesValueNode" and node.get("encoding") == "base16",
            "Unsupported constant encoding")
    data = node.get("data")
    require(isinstance(data, str) and re.fullmatch(r"[0-9a-fA-F]*", data) and len(data) == width * 2,
            "Constant byte width mismatch")
    return bytes.fromhex(data)


def layout(fields, field_kind):
    require(len(fields) <= 128, "Too many fixed fields")
    result = {}
    offset = 0
    for field in fields:
        check_kind(field, field_kind)
        key = name(field.get("name"))
        require(key not in result and key != "class", f"Invalid or duplicate field: {key}")
        fmt, width, kt, getter = wire_type(field.get("type"))
        require(offset + width <= MAX_SIZE, "Layout exceeds maximum size")
        default = None
        if "defaultValue" in field:
            require(field.get("defaultValueStrategy") == "omitted", "Only omitted constants are supported")
            default = constant(field["defaultValue"], fmt, width)
        else:
            require("defaultValueStrategy" not in field, "Default strategy without value")
        result[key] = (offset, fmt, width, kt, getter, default)
        offset += width
    return result, offset


def discriminators(obj, fields, width):
    checks = []
    for disc in nodes(obj, "discriminators"):
        kind = disc.get("kind")
        if kind == "sizeDiscriminatorNode":
            require(integer(disc.get("size"), MAX_SIZE, "discriminator size") == width, "Size discriminator mismatch")
        elif kind == "fieldDiscriminatorNode":
            field = fields.get(disc.get("name"))
            require(field is not None and field[-1] is not None, "Discriminator must reference an omitted constant")
            require(type(disc.get("offset")) is int and disc["offset"] == field[0], "Discriminator offset mismatch")
            checks.append((field[0], field[-1]))
        else:
            raise SchemaError(f"Unsupported discriminator: {kind}")
    require(sum(len(data) for _, data in checks) <= 256, "Too many discriminator bytes")
    return checks



def render_account(obj):
    check_kind(obj, "accountNode")
    require(not obj.get("plugins"), "Unsupported account plugins")
    check_kind(obj.get("data"), "structTypeNode")
    fields, width = layout(nodes(obj["data"], "fields"), "structFieldTypeNode")
    require(type(obj.get("size")) is int and obj["size"] == width, "Account must declare the exact fixed size")
    checks = discriminators(obj, fields, width)
    require(checks, "Account must declare a constant field discriminator")
    cls = pascal(obj.get("name")) + "AccountView"
    lines = [f"class {cls} private constructor(private val __wire: WireView) {{"]
    for key, (offset, fmt, size, kt, getter, _) in fields.items():
        output_type = "WireView" if fmt in ("key", "bytes") else kt
        lines.append(f"    val {ident(key)}: {output_type} get() = __wire.{getter.format(o=offset)}")
    lines += ["", "    companion object {", f"        const val SIZE: Int = {width}",
              f"        fun open(owner: Pubkey, data: ByteArray): {cls} {{",
              '            require(owner.bytes.contentEquals(PROGRAM_BYTES)) { "Unexpected account owner" }',
              '            require(data.size == SIZE) { "Unexpected account size" }',
              "            val view = WireView.borrow(data)"]
    for offset, data in checks:
        for index, byte in enumerate(data):
            lines.append(f'            require(view.u8({offset + index}) == {byte}) {{ "Account discriminator mismatch" }}')
    lines += [f"            return {cls}(view)", "        }", "    }", "}"]
    return lines


def render_instruction(obj):
    check_kind(obj, "instructionNode")
    for unsupported in ("remainingAccounts", "extraArguments", "subInstructions", "byteDeltas", "provides", "plugins"):
        require(not obj.get(unsupported), f"Unsupported instruction {unsupported}")
    require("data" not in obj, "Unsupported instruction data node")
    fields, width = layout(nodes(obj, "arguments"), "instructionArgumentNode")
    discriminators(obj, fields, width)
    require(width <= 65535, "Instruction data exceeds fixed encoding limit")
    params, metas, seen = [], [], set(fields)
    accounts = nodes(obj, "accounts")
    require(len(accounts) <= 64, "Too many fixed accounts")
    for acc in accounts:
        check_kind(acc, "instructionAccountNode")
        key = name(acc.get("name"))
        require(key not in seen, f"Duplicate instruction input: {key}")
        seen.add(key)
        require(type(acc.get("isSigner")) is bool and type(acc.get("isWritable")) is bool and not acc.get("isOptional"),
                "Optional accounts and variable signer roles are unsupported")
        default = acc.get("defaultValue")
        require(default is None or isinstance(default, dict), "Invalid account default")
        if default is None:
            params.append(ident(key) + ": Pubkey")
            expr = ident(key)
        elif default.get("kind") == "publicKeyValueNode":
            expr = 'Pubkey.fromBase58("' + address(default.get("publicKey")) + '")'
        elif default.get("kind") == "programIdValueNode":
            expr = "Pubkey(PROGRAM_BYTES.copyOf())"
        else:
            raise SchemaError("Unsupported account default; PDA/resolver rules must not be dropped")
        metas.append(f"            AccountMeta({expr}, {str(acc['isSigner']).lower()}, {str(acc['isWritable']).lower()})")
    for key, (_, _, _, kt, _, default) in fields.items():
        if default is None:
            params.append(ident(key) + ": " + kt)
    require(len(params) <= 100, "Too many fixed instruction parameters")
    require(sum(len(f[-1]) for f in fields.values() if f[-1] is not None) <= 256, "Too many constant instruction bytes")
    lines = [f"fun build{pascal(obj.get('name'))}({', '.join(params)}): Instruction {{",
             f"    val __data = ByteArray({width})"]
    for key, (offset, fmt, size, _, _, default) in fields.items():
        arg = ident(key)
        if default is not None:
            for index, byte in enumerate(default):
                lines.append(f"    __data[{offset + index}] = {byte if byte < 128 else byte - 256}")
        elif fmt == "bytes":
            lines.append(f'    require({arg}.size == {size}) {{ "Invalid {key} byte width" }}')
            lines.append(f"    {arg}.copyInto(__data, {offset})")
        elif fmt == "key":
            lines.append(f"    {arg}.bytes.copyInto(__data, {offset})")
        elif fmt == "bool":
            lines.append(f"    __data[{offset}] = if ({arg}) 1 else 0")
        else:
            lines.append(f"    writeLe(__data, {offset}, {size}, {arg}.toULong())")
    lines += ["    return Instruction(Pubkey(PROGRAM_BYTES.copyOf()), listOf(", ",\n".join(metas), "    ), __data)", "}"]
    return lines


def render(root, package, account_names=None, instruction_names=None):
    require(isinstance(package, str) and re.fullmatch(r"[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*", package), "Invalid package")
    require(not PACKAGE_KEYWORDS.intersection(package.split(".")), "Package contains a Kotlin keyword")
    check_kind(root, "rootNode")
    require(root.get("standard") == "codama" and re.fullmatch(r"1\.\d+\.\d+", str(root.get("version"))), "Expected Codama 1.x")
    program = root.get("program")
    check_kind(program, "programNode")
    program_id = address(program.get("publicKey"))
    name(program.get("name"))
    digest = hashlib.sha256(json.dumps(root, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()).hexdigest()
    lines = [f"package {package}", "", "import com.selenus.artemis.runtime.Pubkey", "import com.selenus.artemis.runtime.WireView",
             "import com.selenus.artemis.tx.AccountMeta", "import com.selenus.artemis.tx.Instruction", "",
             f'private val PROGRAM_BYTES = Pubkey.fromBase58("{program_id}").bytes.copyOf()',
             f'const val {pascal(program["name"])}SchemaSha256 = "{digest}"', "",
             "private fun writeLe(data: ByteArray, offset: Int, width: Int, value: ULong) {",
             "    for (i in 0 until width) data[offset + i] = (value shr (i * 8)).toByte()", "}"]
    for key, selected, emit in [("accounts", account_names, render_account), ("instructions", instruction_names, render_instruction)]:
        items = nodes(program, key)
        names = [name(item.get("name")) for item in items]
        require(len(names) == len(set(names)), f"Duplicate {key} name")
        require(selected is None or set(selected) <= set(names), f"Unknown selected {key}")
        for item in items:
            if selected is None or item["name"] in selected:
                lines += ["", *emit(item)]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("idl", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--package", required=True)
    parser.add_argument("--account", action="append")
    parser.add_argument("--instruction", action="append")
    args = parser.parse_args()
    try:
        source = render(json.loads(args.idl.read_text(encoding="utf-8")), args.package, args.account, args.instruction)
    except (ValueError, TypeError, KeyError) as exc:
        parser.error(str(exc))
    args.output.write_text(source, encoding="utf-8")


if __name__ == "__main__":
    main()
