import copy
import json
import unittest
from pathlib import Path
from generate import render, SchemaError

KEY = "11111111111111111111111111111111"
PROGRAM = "11111111111111111111111111111112"


def number(fmt):
    return {"kind": "numberTypeNode", "format": fmt, "endian": "le"}


def fixed(size):
    return {"kind": "fixedSizeTypeNode", "size": size, "type": {"kind": "bytesTypeNode"}}


def field(kind, name, ty, value=None):
    result = {"kind": kind, "name": name, "type": ty}
    if value is not None:
        result.update(defaultValueStrategy="omitted", defaultValue=value)
    return result


def fixture():
    f = "structFieldTypeNode"
    a = "instructionArgumentNode"
    tag = {"kind": "numberValueNode", "number": 7}
    layout_id = {"kind": "bytesValueNode", "encoding": "base16", "data": "0102030405060708"}
    disc = lambda n, o: {"kind": "fieldDiscriminatorNode", "name": n, "offset": o}
    return {"kind": "rootNode", "standard": "codama", "version": "1.9.2", "program": {
        "kind": "programNode", "name": "vault", "publicKey": PROGRAM, "version": "1.0.0",
        "accounts": [{"kind": "accountNode", "name": "vaultState", "size": 57,
                      "data": {"kind": "structTypeNode", "fields": [
                          field(f, "discriminator", number("u8"), tag),
                          field(f, "version", number("u8"), {"kind": "numberValueNode", "number": 1}),
                          field(f, "flags", number("u16")),
                          field(f, "layoutId", fixed(8), layout_id),
                          field(f, "schemaEpoch", number("u32")),
                          field(f, "amount", number("u64")),
                          field(f, "authority", {"kind": "publicKeyTypeNode"}),
                          field(f, "active", {"kind": "booleanTypeNode", "size": number("u8")})]},
                      "discriminators": [disc("discriminator", 0), disc("version", 1), disc("layoutId", 4)]}],
        "instructions": [{"kind": "instructionNode", "name": "deposit", "accounts": [
            {"kind": "instructionAccountNode", "name": "vault", "isSigner": False, "isWritable": True},
            {"kind": "instructionAccountNode", "name": "authority", "isSigner": True, "isWritable": False},
            {"kind": "instructionAccountNode", "name": "systemProgram", "isSigner": False, "isWritable": False,
             "defaultValue": {"kind": "publicKeyValueNode", "publicKey": KEY}}],
            "arguments": [field(a, "discriminator", fixed(2), {"kind": "bytesValueNode", "encoding": "base16", "data": "07ff"}),
                          field(a, "amount", number("u64")), field(a, "memo", fixed(3)),
                          field(a, "active", {"kind": "booleanTypeNode", "size": number("u8")})],
            "discriminators": [disc("discriminator", 0)]}]
    }}


class CodegenTests(unittest.TestCase):
    def setUp(self):
        self.root = fixture()
        self.program = self.root["program"]
        self.ix = self.program["instructions"][0]
        self.account = self.program["accounts"][0]

    def test_deterministic_typed_output(self):
        text = render(self.root, "example.vault")
        self.assertEqual(text, render(json.loads(json.dumps(self.root, sort_keys=True)), "example.vault"))
        self.assertIn("val `amount`: ULong get() = __wire.u64(16)", text)
        self.assertIn("val `authority`: WireView get() = __wire.slice(24, 32)", text)
        self.assertIn("val __data = ByteArray(14)", text)
        self.assertIn("writeLe(__data, 2, 8, `amount`.toULong())", text)
        self.assertIn("require(view.u8(11) == 8)", text)
        self.assertIn("__data[1] = -1", text)
        self.assertIn("__data[13] = if (`active`) 1 else 0", text)
        self.assertIn("AccountMeta(`authority`, true, false)", text)

    def test_committed_kotlin_fixture(self):
        root = Path(__file__).resolve().parents[3]
        target = root / "foundation/artemis-vtx/src/commonTest/kotlin/com/selenus/artemis/vtx/generated/VaultClient.kt"
        self.assertEqual(target.read_text(encoding="utf-8"),
                         render(self.root, "com.selenus.artemis.vtx.generated"))

    def test_bad_layout_offsets_and_sizes(self):
        self.account["discriminators"][2]["offset"] = 3
        with self.assertRaises(SchemaError): render(self.root, "example.vault")
        self.account["discriminators"][2]["offset"] = 4
        self.account["size"] = 56
        with self.assertRaises(SchemaError): render(self.root, "example.vault")

    def test_wrong_owner_schema_and_names(self):
        for bad in ("1", "0" * 32, 'x"\n'):
            self.program["publicKey"] = bad
            with self.assertRaises(SchemaError): render(self.root, "example.vault")
        self.program["publicKey"] = PROGRAM
        self.ix["name"] = 'x;evil()'
        with self.assertRaises(SchemaError): render(self.root, "example.vault")
        self.ix["name"] = "deposit"
        for pkg in ("x.class", "bad;evil"):
            with self.assertRaises(SchemaError): render(self.root, pkg)
        self.root["version"] = "2.0.0"
        with self.assertRaises(SchemaError): render(self.root, "example.vault")

    def test_unsupported_encodings_and_resolution_fail_closed(self):
        original = copy.deepcopy(self.ix)
        for change in (
            {"remainingAccounts": [{}]}, {"extraArguments": [{}]},
            {"arguments": [field("instructionArgumentNode", "value", {"kind": "bytesTypeNode"})]},
            {"accounts": [{"kind": "instructionAccountNode", "name": "vault", "isSigner": "either", "isWritable": True}]},
            {"accounts": [{"kind": "instructionAccountNode", "name": "vault", "isSigner": False, "isWritable": True,
                           "defaultValue": {"kind": "pdaValueNode"}}]},
        ):
            self.ix.clear(); self.ix.update(copy.deepcopy(original)); self.ix.update(change)
            with self.assertRaises(SchemaError): render(self.root, "example.vault")

    def test_selecting_fixed_surface_is_explicit(self):
        unsupported = copy.deepcopy(self.ix)
        unsupported["name"] = "dynamic"
        unsupported["remainingAccounts"] = [{}]
        self.program["instructions"].append(unsupported)
        with self.assertRaises(SchemaError): render(self.root, "example.vault")
        text = render(self.root, "example.vault", instruction_names=["deposit"])
        self.assertNotIn("buildDynamic", text)
        with self.assertRaises(SchemaError): render(self.root, "example.vault", instruction_names=["unknown"])

    def test_constant_overflow_and_duplicate_fields(self):
        self.ix["arguments"][0]["defaultValue"]["data"] = "07"
        with self.assertRaises(SchemaError): render(self.root, "example.vault")
        self.ix["arguments"][0]["defaultValue"]["data"] = "07ff"
        self.ix["arguments"].append(self.ix["arguments"][0])
        with self.assertRaises(SchemaError): render(self.root, "example.vault")


if __name__ == "__main__":
    unittest.main()
