# Artemis fixed-layout client generator

Render Codama 1.x fixed-layout schemas into Kotlin source that uses the native Artemis runtime. The generator uses only the Python 3 standard library and introduces no application runtime dependency on Python, Codama, sol4k, or Hopper.

## Usage

```sh
python3 tools/artemis-codegen/generate.py program.codama.json ProgramClient.kt \
  --package com.example.program
```

The primary program in the root node supplies the program address. Additional programs are not rendered. Use repeatable `--account name` and `--instruction name` selectors to choose nodes from the primary program. Omitting a selector renders every node in that category. Generate separate programs into distinct Kotlin packages to avoid declaration collisions.

Add the resulting file to a Kotlin source set that depends on `artemis-core` and `artemis-tx`. Call a generated `build<Name>` function to obtain a native `Instruction`; pass it to the existing planner or engine. Account classes expose `open(owner, data)` and bounded typed properties backed by `WireView`. Pass the actual owner from RPC. Borrowed account bytes must remain stable throughout use; copy field bytes when retaining an owned value.

## Supported input

- Codama standard root version 1.x, primary program only.
- Fixed-size account structs with at least one omitted constant field discriminator and a declared exact size. Every declared field or size discriminator is checked; layouts without these identity checks are rejected.
- Little-endian signed/unsigned integers through 64 bits, one-byte booleans, public keys, and fixed-size raw bytes.
- Fixed instruction account order, boolean signer and writable roles, literal public-key and program-ID defaults. Defaulted account slots are bound, not user-overridable.
- Omitted constant argument fields with exact-width integer, boolean, or base16 byte values.
- Strict bounded schema sizes, fixed-width arguments and deterministic source generation. Account getters return unsigned or signed Kotlin scalars; public-key and byte fields remain borrowed views.

Hopper's Codama 1.9.2 projection of compatible fixed layouts is a supported input shape. Hopper's header discriminator, version and layout ID can each be verified independently. Its richer manifest metadata, dynamic or bounded containers, PDA recipes, policies and return-value contracts are not imported by this generator. Other unsupported features include Codama 2.x, defined-type links, constant-discriminator nodes, optional or variable signer roles, remaining-account groups, non-little-endian integers and dynamic layouts. Such nodes in the selected surface raise an error; the renderer does not guess their semantics.

The generated SHA-256 digest commits to the parsed input document in deterministic key order. It is not an authenticated program identity or deployment commitment. Account views check the supplied program owner, size and declared discriminators; they do not establish PDA identity, initialization, authorization, or every custom program invariant.

## Resource-aware planning

The generated builder returns a native Instruction, so the optional resource planner can match its program address and exact instruction discriminator prefix. Supply measured costs using the InstructionResourceProfiles table, or a deterministic callback for costs that vary with arguments. These estimates are independent of the input schema and must be refreshed for changes in program behavior or account state. The generated schema digest is not an on-chain deployment attestation.

For an example of profile registration, reserves and planning, see [resource-aware planning](../../docs/RESOURCE_PLANNING.md). The generator's runtime dependencies remain artemis-core and artemis-tx; applications that use the planner additionally depend on artemis-vtx. The generated vault fixture includes a resource-planning regression with synthetic costs, not a published program benchmark.

## Validation

```sh
cd tools/artemis-codegen
python3 -m unittest discover -s tests -v
```

The synthetic vault schema in `tests/test_codegen.py` has no deployed program contract. Its generated Kotlin file is checked byte-for-byte against the committed fixture in `artemis-vtx`. Native fixture tests check layout validation, borrowed field behavior, exact instruction data, and account ordering. Run `./gradlew :artemis-vtx:jvmTest` at the SDK root for native integration qualification.

The current development line is unpublished. No claim of complete upstream renderer parity is made.
