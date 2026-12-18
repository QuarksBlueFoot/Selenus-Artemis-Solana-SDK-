# Changelog

## Unreleased (2.4.0 development)

Native v1 transaction execution, structural planning, signing integrity, RPC transport improvements and release preparation. This section describes source changes, not a published artifact.

### Development line additions

- Add `/sysvars` to Artemis Core and the Kit adapter: Kit's `@solana/sysvars` 8.6.0 with no dependency, which `@solana/kit` depends on and does not re-export. The same ten addresses, the same records from the same bytes for the nine sysvars Kit reads, the same codes and contexts apart from the refusals the adapter README lists, and fetchers that send Kit's requests and keep the decoder's error as the cause of a failed decode. Beyond Kit: readers that answer whether a slot had a block, what a slot's hash was and how much stake an epoch had from the account's bytes, found as the runtime finds them, with nothing decoded and nothing copied; several sysvars from one request, so that all of them are of one slot; epoch arithmetic as solana-epoch-schedule 3.4.0 works it out; the rent-exempt minimum without a request; and what `getStakeActivation` answered before Agave 2.0 removed it, for any number of stake accounts, by the integer rule of solana-stake-interface 5.1.1. On devnet the effective stake of the accounts delegated to four validators added up to the `activatedStake` that `getVoteAccounts` reported for each, to the lamport. Kit 8.6.0 refuses a blockhash of the wrong length with the address codes; this uses Kit's blockhash codes, 4 and 5, with the same context. The other refusals that differ, among them a write into a buffer too short for the record with a value refused further on, and fetched text that is not canonical base64, are listed in the adapter README.

- Read and write the sysvar records through one DataView for each record or list. A bigint put together from two 32-bit halves is four operations and `getBigUint64` on a view at hand is one: on the Seeker 16,384 words took 2.2 ms to read that way against 9.0 ms, and 0.9 ms to write against 7.6 ms. There, decoding the whole slot history takes 2.31 ms against Kit's 21.2 ms, the 512 entries of stake history 231 µs against 4.55 ms, and encoding them 495 µs against 2.31 ms; asking whether one slot had a block takes 1.73 µs against the 20.6 ms Kit needs to decode the account first. The lists of hashes differ most: Kit writes each hash as Base58 with bigint arithmetic, about 0.3 ms a hash on Hermes, and decodes the 512 slot hashes in 156 ms, against 2.62 ms here, where one slot's hash is found in 6.97 µs. On Node 22.16.0 the records decode 20 to 68 times faster than with Kit 8.6.0 and encode 4.4 to 17 times faster.

- Add `/promises` and `/functional`: Kit's `safeRace`, `getAbortablePromise`, `isAbortError` and `pipe`, with the same answers but one: an abortable promise whose signal has no `reason`, as React Native's has none, rejects with an `AbortError`, where Kit's rejects with `undefined`. An abortable promise takes its listener off the signal when it settles: a thousand calls with one signal leave none on it, where Kit 8.6.0 leaves a thousand. A signal without `removeEventListener`, or with one that throws, keeps the listener, as Kit's keeps every one, and the caller still gets the promise's outcome. On a signal an application keeps, Kit's calls hold about 0.6 KB each on the Seeker and 0.8 KB on Node, and each costs more than the one before, because the signal walks its listeners on every add: over 20,000 calls on the Seeker, with the `abort-controller` package React Native installs, Kit's took 226 µs a call and held 11.7 MB, and this one 10.7 µs and nothing. A race settles in three turns of the microtask queue, where Kit's takes six, and keeps nothing of the races that are over: raced 20,000 times against a promise that never settles, `Promise.race` kept 238.6 bytes a race on the Seeker and 312.7 on Node 22.16.0, and Kit's race and this one none on the Seeker and at most a byte a race on Node. `bench-promises.cjs` records these on Node and on the Seeker.

- Give `/accounts` the rest of Kit's `@solana/accounts`: `fetchArtemisParsedAccount`, `fetchArtemisParsedAccounts`, `parseArtemisParsedAccount`, `parseArtemisBase58Account`, `decodeArtemisAccount`, the four checks and `ARTEMIS_BASE_ACCOUNT_SIZE`, with Kit's codes and contexts. A failed decode keeps the decoder's error as its cause, which Kit drops; a parsed answer is copied, where Kit adds `parsedAccountMeta` to the node's own object; parsed reads of more than 100 accounts go in requests of 100, where Kit sends one that a node refuses.

- Return the accounts of `fetchArtemisAccounts`, `fetchArtemisAccountFields` and `fetchArtemisParsedAccounts` in an ordinary array, as Kit's functions do, each record in it still frozen; the declarations no longer say `readonly`. A request that fails ends a read of many accounts, and no request is sent after it: a node that refused one part, for its rate limit or a bad address, is not asked for the rest. An RPC object whose answers carry no `context` is read without a floor for the later requests, or with the caller's.

- Read the activation of many stake accounts with one schedule. A cluster's schedule never changes, so `fetchArtemisStakeActivations` asks for it once for each RPC object, and reads that begin together wait on that one request. The request carries no caller's signal: an abort ends the wait of the caller whose signal it is, and the others still get their answer. A request that fails is not kept, so the next read asks again. When a request for the stake accounts fails, the read ends with its error and no further request is sent.

- Type `fetchArtemisSysvars` from the names it is given. With a list of known names the record has those sysvars and no others; with names known only as sysvar names each one is optional; with `inPlace` known only as a boolean each list may be a reader or a decoded record. An empty list types as `never` and is refused when the call runs.

- Accept Kit's own stores in `createArtemisSlotTrackedStore` under `--exactOptionalPropertyTypes`. Kit's states declare `data` as `undefined` until a value arrives, which the optional property refused under that flag.

- Test the new entry points against Kit and against faults. The pinned script has 90 cases, and the type checks of both packages, under ESM and CommonJS, run again with `--exactOptionalPropertyTypes`. Seeded with 16 faults in the code and 4 in the declarations, the tests failed for all 20, two of the declaration faults only under that flag. `verify.sh` runs the test files with a collector, so that `promises.contract.cjs` and the pinned script can read on the heap what a race keeps; both measure `Promise.race` beside it, so a heap that cannot show a leak fails the test. It also runs `bench-sysvars.cjs` and `bench-promises.cjs` when benchmarks are asked for. On the Seeker 34 test files ran 317 tests: 315 passed and 2 were skipped, the heap check among those that passed.

- Run the phone's test bundles in strict mode, as Node runs the files. The bundler wrote an entry file's `"use strict"` after the harness's banner, where it is a plain expression, so the test or benchmark file ran in sloppy mode, and Kit's modules with it; Artemis's modules kept their own directive. The `pipe` test found it: a step called on its own saw the global object as `this`. The directive now comes first.

- Rework the key code for an engine that interprets bytecode, as Hermes does in React Native. The thirteen columns of a product are carried in one chain, and a square's in two chains of half the length, half the operations of carrying every column twice. The point doubling and addition exist a second time with every field step written into them and the limbs in local variables, in fewer than 256 registers; they are chosen once, when the module loads, where `HermesInternal` exists, and Node keeps the small functions, which its compiler runs about twice as fast. A base multiplication reads its table by multiplying each of eight candidates by one or by zero, two limbs to a double, with no index or branch on a secret digit. SHA-256 and SHA-512 keep their window and working words in local variables with sixteen rounds written out, and the walk behind the curve test no longer calls `Math.imul`. On a Solana Seeker, measured the same evening against that morning's code: a key pair from a seed went from 1.34 to 0.85 ms, a signature of 200 bytes from 1.57 to 1.04 ms, a verification from 3.24 to 2.28 ms and a check by a prepared verifier from 1.79 to 1.28 ms; a 256-candidate address search took 7.58 ms against 13.09 ms the day before. On Node 22.16.0 a signature of 200 bytes went from 45.7 to 36.7 µs, against 41.6 µs for Kit 8.6.0 through native WebCrypto, and one verification from an address from 114 to 86.0 µs against 146 µs; on Node 26.15.0 a signature takes 36.0 µs against Kit's 35.2 µs. Over Kit's own functions, /webcrypto is now level with or ahead of Node's native Ed25519 in every row but loading 32 private key bytes on Node 26.15.0. The key module grew from 94 KB to 185 KB of source and from 77 KB to 129 KB of Hermes bytecode.

- Test the rework against the code before it, on both paths. With the small functions and again with the written-out steps forced, 40,000 rounds gave the same key pairs and signatures as before and the same answer to 780,000 verifications, among them signatures with one bit changed, generated bytes, encodings at the edges of the field, and keys and nonces with a part of small order. Both hashes agreed with `node:crypto` on 30,000 messages across the block boundaries. New tests compare each written-out step with the called one on points with limbs at their bound, run the RFC 8032 vectors and generated keys with the written-out steps forced, and read every table entry for all 32 rows and every digit from −8 to 8. Another hashes messages built so that every sum of 32-bit halves of one kind in the first block of SHA-512 lands exactly on a multiple of 2^32, where the carry taken by division is decided; a random message does that about once in 2^30 sums. All 32 engine-neutral test files pass on the Seeker with this code. Of 2,509 single faults seeded into the changed lines, the tests failed or did not finish on 2,483. Of the 26 that passed, 16 change nothing that can be observed: shifts whose differing bits a mask drops or that move past bit 31, a rounding constant that changes only which way an exact half rounds, loop bounds one past the end of an array whose extra writes are dropped or written again, a mask that would also match a magnitude of 9, an index written as `at - 0`, and a limit whose two branches agree where its comparison changes. One takes the inverse walk down another valid path to the same answers. Five were carries in the SHA-512 rounds and schedule, the case the hash test was written for: seeded with every fault the tool makes into the compression, 3,526, that test alone fails or does not finish on 3,510, and the 16 it leaves are in the additions that end a block, as are the last four of the 26. A sum there lands on 2^32 only after a search of about 2^32 tries.

- Verify a single signature with two scalars of half the length. A check asks whether S·B − k·A − R is the neutral point, and most of its cost was the 253 doublings that carry the challenge k. Euclid's algorithm on eight times the group order and k gives an odd u and a v, each of about 128 bits, with v equal to u·k modulo eight times the group order, and the check becomes (u·S)·B − v·A − u·R with four scalars sharing 128 doublings. The modulus and the odd u keep the validator's strict rule exact for keys and nonces that carry a part of small order, and R's bytes are required to be below the prime because R is now decompressed, not compared. On Node 22.16.0 one verification of 200 bytes from an address went from 182 µs to 114 µs, against 144 µs for Kit 8.6.0 through native WebCrypto; on Node 26.15.0 it takes 115.4 µs against Kit's 115.5 µs.

- Move the Ed25519 field from fifteen limbs of 17 bits to thirteen limbs of 20 and 19 bits, which makes 169 terms a multiplication in place of 225. A multiplication went from 63 ns to 51 ns and a squaring from 43 ns to 34 ns on Node 22.16.0, and a run of squarings keeps its limbs in local variables. Everything built on the field is faster for it: a key pair from a seed took 59.2 µs and takes 42.9 µs, a prepared verifier 71.9 µs and 59.9 µs, a search of 4,096 candidate addresses 4.85 ms and 3.73 ms. A verifier's table is 20 KB where it was 23 KB.

- Encode a signature's R and a new key's public key through the open inverse, with z masked. The open inverse takes a time that depends on what it inverts, so z is first multiplied by 255 secret bits that are independent of the scalar: the low half of the nonce's hash for a signature, the nonce prefix for a key. The product is spread evenly over the field whatever z is. This removes a chain of 254 squarings from every signature and every key. With the field, a signature of 200 bytes went from 62.0 µs to 45.7 µs on Node 22.16.0; Kit's native path takes 40.1 µs there and 35.1 µs on Node 26.15.0, so one signature is still slower than Kit's.

- Test the three changes against the code before them and against bigint. The old and new code gave the same key pairs and signatures and the same answer to 2,340,000 verifications in 120,000 rounds, among them signatures made with the scalar itself for keys and nonces with a part of small order. Of 2,174 single faults seeded into the new code the tests fail or do not finish on 1,992, and the 182 that pass were read: equivalent arithmetic, buffers longer than needed, and the requirement that R be below the prime, which cannot be told from its absence without a discrete logarithm. The Seeker was not attached when these were made; measured on it that evening, they had taken a signature of 200 bytes from 1.95 ms (December 14) to 1.57 ms and a verification from 5.98 ms to 3.24 ms.

- Write the 32-byte address conversion out for Hermes, after measuring it on a Seeker. As loops over two tables of constants it took 13.4 µs to decode an address and 13.5 µs to encode one there, most of the time of compiling a transfer or decoding a token account on that engine, which has no compiler to turn the loops into arithmetic. Each direction is now one fixed sum of products written out with its constants, 16 lines to decode and 9 to encode, held in local variables; text is read with one `TextEncoder.encodeInto` call where the engine has one that works; and no `BigInt` is used even at load. On the Seeker that is 4.2 µs and 4.4 µs. Compiling a legacy transfer went from 52.0 to 22.1 µs and a twelve-instruction V1 batch from 694 to 303 µs (Kit 8.6.0: 1.91 ms and 24.8 ms), decoding a token account from 46.7 to about 18 µs, a lookup table of 256 addresses from 3.61 to 1.24 ms, and reading a landed legacy transfer from a node's JSON from 65.9 to 28.9 µs. On Node the new code decodes 40 to 60 nanoseconds slower and encodes 50 to 150 faster. It gave the same bytes, text or error message as the table-driven code on 1,200,000 generated inputs.

- Add `tryDecodeArtemisAddress` to `/address`: the 32 bytes, or `null` for anything that is not the canonical text of 32 bytes, and nothing thrown. A thrown and caught error costs more than the conversion on Hermes, so the places that only ask whether text is an address now ask this: reading landed transactions, off-chain messages, and a lifetime that names both a nonce and a blockhash.

- Send 32-byte values through the address conversion in the general Base58 codec, and text only when its count of digits is one 32 bytes can have. On the Seeker a key as text went from 23.3 to 4.5 µs and back from 10.5 to 4.4 µs (Kit: 302 and 292 µs); on Node 22 writing a key went from 1.5 to 0.27 µs. `/text` now builds on `/address` and on nothing else.

- Make `fetchArtemisLookupTables` a plain function that answers a promise, with one request and one step after it for up to 100 tables. An awaited `async` function costs about 2.5 µs on Hermes, more than that step. Reading three fetched tables went from 15.8 to 12.0 µs on the Seeker and thirty from 57.5 to 51.4 µs (Kit: 17.0 and 76.9 µs). Whatever the request object gives back, a value, a thenable or a rejection, the caller gets a promise of its own realm, and nothing is thrown at the call.

- Test the address conversion's written-out constants against `BigInt`: one address for each sum chosen so the sum lands just above a multiple of 2^32, every digit position around the largest value, the first values past 32 bytes, 4,000 random strings of digits, and the codec with `TextEncoder` absent and broken four ways. Of 1,245 single faults seeded into the source the tests pass 84, none of which changes a result.

- Make coded errors and plugin clients faster on Hermes, after measuring them on a Seeker. The first run on the phone read a failed preflight into an error in 46.2 µs against 44.5 µs for Kit 8.6.0's development build, and most of that time was the message. A message is now built by index over a context the module made itself, and a code's sentence is worked out once; a client that holds ordinary values is copied by a spread; and `getMinimumBalance` gives one resolved promise for a price it knows. Against Kit's production build on the Seeker, a node's failure is now read in 6.5 to 7.8 µs against 10.6 to 12.6 µs, the preflight in 21.6 µs against 57.7 µs, a client of five plugins with cleanups is made and disposed in 23.5 µs against 57.2 µs, and twelve account sizes are priced in 43.5 µs against 89.2 µs. No answer changed. That `__proto__`, `__code` and `cause` among a node's error data stay out of the context is now tested, as is every kind of property through several copies of a client. `bench-errors.cjs` takes `--production` for an engine whose environment cannot be set from outside, and installs `Symbol.dispose` where the engine has none: without it Kit's `withCleanup` files its method under the text key `undefined`.

- Fix the Hermes device harness reporting a failed benchmark as a success: `process.exit` with a status threw inside a promise, and the status was lost.

- Add `/errors` to Artemis Core and the Kit adapter: Kit's 340 error codes under Kit's numbers, with no dependency and no table of messages, where `@solana/errors` brings `chalk` and `commander`. `artemisErrorFromTransactionError`, `artemisErrorFromInstructionError` and `artemisErrorFromJsonRpcError` turn what a node reports into the code and context Kit 8.6.0 gives it: 3,438 failures and 410 JSON-RPC errors were put to both, and over HTTP the two agree down to which numbers are bigints. An `ArtemisSolanaError` is read by Kit's `isSolanaError` and Kit's errors by `isArtemisSolanaError`, by shape; it is not an instance of Kit's class, and its message is one line made from the code's name and the context, the same in every build, not Kit's sentence. Four inputs get an answer here where Kit 8.6.0 throws a `TypeError`: a JSON-RPC code it has no entry for, such as a provider's rate limit (in a development build, also through `rpc.getSlot().send()`), a preflight failure with no data, `InsufficientFundsForRent` with no detail, and `isSolanaError` with a code on an error that has no context. `toArtemisSolanaError` converts what `/rpc-api` and `/confirmation` throw, and `decodeArtemisSolanaErrorMessage` reads the message a production build of Kit writes. The source is 34 KB against 133 KB for the Node build of `@solana/errors`. Its tests pass on Hermes on a Seeker.

- Add `/client` to Artemis Core and the Kit adapter: clients grown from plugins in the shape of Kit's `@solana/plugin-core`, taking Kit's plugins and usable as plugins of Kit's client. Cleanups are kept as a chain for each client and not as one shared list, so disposing one of two clients grown from the same base runs its own cleanups and the base's and leaves the other's alone, where Kit 8.6.0 runs both; `buildArtemisClient` applies a list of plugins and closes what the earlier ones opened when one fails. `createArtemisMinimumBalance` is Kit's `getMinimumBalance` with a memory: two answers that fit the node's rule (the price of a byte times the bytes and 128 more) fix the price, and later sizes are worked out, so twelve sizes take 2 requests where Kit makes 12. Answers that do not fit the rule are never extended, and the price is asked for again after five minutes; a devnet node agreed with the rule on eight sizes on December 16, 2026. `createArtemisAccountFetching` is Kit's `fetchAccounts` and reads more than 100 addresses in several requests, where Kit sends one and is refused. Making and disposing a client of five plugins took 6.67 µs against 15.6 µs for Kit on Node 26.15.0. Its tests pass on Hermes on a Seeker.

- Add key files. `/keys` gains `encodeArtemisKeyFile` and `decodeArtemisKeyFile`, the JSON array `solana-keygen` writes, as bytes that can be cleared and with errors that give a position and never the contents. The adapter and core packages gain a Node-only `./key-files` entry point with `writeArtemisKeyFile` and `readArtemisKeyFile`. The file is the one Kit's `writeKeyPair` writes, byte for byte. It is written to a temporary file, flushed, and linked or renamed into place, so the name holds a whole key or nothing, where Kit writes into the destination and empties an existing file before replacing it; a directory that had to be made is for its owner alone; the public half is checked against the seed; and there is a reader, which Kit has not, that can refuse a file others may read. File modes are not enforced on Windows, and the result says so.

- Add `iterateArtemisSlotTracked` to `/reactive`, for Kit's `createAsyncGeneratorWithInitialValueAndSlotTracking`: one request and one subscription read as a single async iterable in slot order, with nothing sent before the first read. A failure is delivered after the values that arrived before it, where Kit's generator drops them.

- Add `/webcrypto` to Artemis Core and the Kit adapter: the six SubtleCrypto methods Kit calls (`generateKey`, `importKey`, `exportKey`, `sign` and `verify` for Ed25519, `digest` for SHA-256 and SHA-512), served from `/keys` with no dependency. `installArtemisWebCrypto` stands where `@solana/webcrypto-ed25519-polyfill` and `@noble/ed25519` would: on a runtime with no `crypto.subtle` it defines one, and over an existing one it routes each call, leaving Ed25519 with a host that has it (asked once) and every other algorithm with the host always; `uninstall()` restores each property as it was found. `createArtemisSubtleCrypto` gives the same methods as an object. Keys are `CryptoKey`-shaped objects whose material is held inside the module, read and written as `raw`, `spki`, `pkcs8` and `jwk`, copied on the way in and out. Kit 8.6.0's own key, address, signer and transaction-signing functions give identical results over it and over the host's SubtleCrypto in the pinned script. Compared with Node's SubtleCrypto over 738 valid and invalid calls, the answers differ on 28 on Node 26: 16 lenient encodings this refuses and 12 refusals under a different name. Verification counts checks by public key, not by key object, so code that makes a key from an address for every check still gets a prepared key from its second check. On Node 26 Kit's `signBytes` took 61.3 µs over it against 221 µs over Kit's polyfill and `verifySignature` 75.7 µs against 787 µs; the polyfill is faster at `generateKeyPair` alone, and the host's native Ed25519 is faster at one signature and one first verification, which is why it is left in place where it exists. Not yet run on Hermes on a device.

- Make address derivation and repeated verification faster in `/keys`, and add `createArtemisVerifier`. Whether 32 bytes are a curve point is now decided without a square root: the Jacobi symbol of (y² − 1)(d·y² + 1) is computed by a walk of halvings and additions in the manner of a binary greatest-common-divisor, 26 steps at a time on the low 32 bits and applied to 26-bit limbs held in doubles, in place of a chain of 252 squarings. Finding an associated token address took 8.7 µs against 216 µs for Kit 8.6.0 on Node 26.15.0, where it took 30.6 µs before, and a typed signer's address 23.9 µs where it took 83.2 µs. The same walk inverts public field elements in a third of the time; secrets keep the fixed chain of squarings. `createArtemisVerifier(key)` prepares a key that checks many signatures: a table of the key's multiples, four rows at the first check and the other twelve after the fifth, read from one kept chain of doublings. With the table complete a check took 70.4 µs against 90.6 µs for Kit's `verifySignature` with its key imported, and twenty signatures of one key took 1.91 ms against 2.03 ms from the address. Its answers are those of `verifyArtemisSignature`, the validator's strict rule, for every signature. A verifier from `createArtemisV2Verifier` now keeps a prepared Ed25519 key from the second signature it sees by an address, and verifying a transfer it has seen the keys of took 98.2 µs where it took 224 µs. One signature (61.1 µs against 38.2 µs) and one verification from an address (178 µs against 119 µs) remain slower than Kit's native WebCrypto path on Node.

- Make `Pda.findProgramAddress` and the JVM and Android `isOnCurve` faster in `artemis-core`. The curve test is the same Jacobi-symbol walk, on 26-bit limbs in `Long`s, in place of a `BigInteger` square root, and the search builds its hash input once and changes only the bump byte. On one desktop with JDK 17 the curve test took 1.77 µs where it took 22.7 µs, and a search with three seeds 4.1 µs where it took 49.1 µs. The test follows the validator in one case where it did not: an encoding whose y is not below the prime is read modulo the prime, where it was refused before. Only the 38 encodings with such a y can get a different answer, out of 2^256, so no address derived from a hash changes. The Kotlin and JavaScript tests share one digest of answers over the same generated and structured encodings.

- Add `/typed-signers` to Artemis Core and the Kit adapter, for [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/pull/759), the proposal of December 8, 2026 for transactions a post-quantum key can sign. The proposal's status is Idea: no cluster accepts these transactions, the layout may change, and a V2 transaction's ID is not yet defined. `createArtemisMlDsaKeyPair` and `createArtemisMlDsaVerifier` are ML-DSA-44 as FIPS 204 specifies it, in plain JavaScript with no `BigInt`, no WebCrypto and no dependency, giving the same key and signature bytes as NIST's vectors, `@noble/post-quantum` and Node 26. `findArtemisTypedSignerAddress` derives a typed signer's address. `measureArtemisV2`, `compileArtemisV2`, `inspectArtemisV2Transaction`, `signArtemisV2Transaction` and `verifyArtemisV2Transaction` build, read, sign and verify V2 transactions whose signers are Ed25519 keys, ML-DSA-44 keys or both. On a Seeker a signature takes 13.0 ms against 29.6 ms for `@noble/post-quantum`, and a verification with a prepared key 1.32 ms

- Add `/reactive` to Artemis Core and the Kit adapter: the stores a user interface subscribes to, covering Kit's `@solana/subscribable` package and its slot-tracking store. `createArtemisActionStore`, `createArtemisStreamStore` and `createArtemisSlotTrackedStore` pass through the states Kit's stores pass through, in the same order, and a store or publisher from either library serves the other's helpers. `createArtemisDataPublisher`, `artemisDataPublisherFromEventTarget`, `demultiplexArtemisDataPublisher`, `iterateArtemisDataPublisher` and `iterateArtemisStore` are the publishers and iterables. `selectArtemisStore`, which Kit has no counterpart for, is a view of part of a store that notifies only when that part changes. Nothing uses `EventTarget`, `CustomEvent`, `AbortSignal.any` or `Promise.withResolvers`, so it runs on Hermes, where Kit's side did not start. A listener that throws does not keep other listeners from hearing a change and does not turn a finished action into an error, as it does in Kit. Publishing 1,000 values to one subscriber took 8.8 µs against 54.5 µs for Kit 8.6.0 on Node 26.15.0, a stream store 63.5 against 88.3 µs, and an account tracked by slot 83.0 against 113 µs.

- Search for an address by stepping along the curve. `grindArtemisKeyPair`, `grindArtemisKeyPairs` and the signer forms cover Kit's `grindKeyPair` family. A key that is not extractable, the default, needs no seed, so the search hashes one seed into a scalar `a` and point `P` and visits `P + 8jB`, `P - 8jB` and their negatives: four candidates for fifteen field multiplications and a share of one inversion, in place of a key pair each. Every key returned starts from a seed of its own and is rebuilt by a full base multiplication before it is returned. Such a key signs and can never be exported; `extractable: true` searches ordinary seeds instead. On one desktop 4,096 candidates took 4.85 ms against 83.8 ms for Kit 8.6.0 on Node 22.16.0 and 5.05 ms against 47.8 ms on Node 26.15.0, on one thread. For an extractable key Kit remains faster: 85.4 ms against 201 ms, and 45.1 ms against 191 ms. `createArtemisKeySearchPool` from the Node-only `/key-pool` subpath spreads a search across workers; a million candidates took about 0.19 s on eight workers against about 1.1 s on one thread. On Hermes on a Seeker, outside an application, a 256-candidate search took 13.1 ms against 395 ms with a key pair per candidate.

- Add `/amounts` to Artemis Core and the Kit adapter: amounts of SOL and tokens as whole numbers of their smallest unit, covering Kit's `@solana/fixed-points` and its `sol` helpers. The values have Kit's shape and pass between the libraries in both directions. A kind of amount is described once (`artemisDecimalAmounts`, `artemisBinaryAmounts`, `artemisTokenAmounts`, `artemisSolAmounts`) and makes, checks, encodes and decodes its values; one set of operations serves decimal and binary amounts, 24 names for Kit's 56. `shareOfArtemisAmount` takes a fraction of an amount with one rounding and one range check, `splitArtemisAmount` divides an amount among weights so that the parts add up exactly, and `sumArtemisAmounts` checks a total once. Checked against Kit on 12,000 generated amounts per run, with the same value or the same refusal required from each; 476 of 523 mechanically seeded faults failed the tests and the rest changed no result. Width and scale stop at 1,024 bits, since Hermes holds no bigint past 65,536 bits. For 200 values on Node 26.15.0, SOL is read from text in 17.5 µs against 40.9 µs for Kit and a u64 amount from bytes in 8.15 µs against 67.4 µs; on Hermes on a Seeker, SOL from text takes 298 µs against 3,129 µs.
- Add `/lookup-tables` to Artemis Core and the Kit adapter: fetch address lookup tables. `fetchArtemisLookupTables` takes table addresses, compiled message bytes, a transaction or a compiled message object, and returns the map Kit's `fetchAddressesForLookupTables` returns together with each table's state and a second map holding only the addresses a transaction sent now can load: addresses appended in the slot of the answer and tables being deactivated are left out. More than 100 tables are asked for in parts held to one slot, a table named twice is kept once, an index its table does not hold is refused with the table's length, and a table the node answers as bytes is decoded. `decompileArtemisKitTransactionMessageFetchingLookupTables` is Kit's function of that name from message bytes, and `decodeArtemisLookupTable` reads a table account's bytes. Checked against Kit on generated tables and on devnet tables; 152 seeded faults all failed the tests. A table of 256 addresses is decoded from its bytes in 93.6 µs against 1,194 µs for Kit's codecs on Node 26.15.0, and in 3.61 ms against 77.5 ms on Hermes on a Seeker. Thirty fetched tables are read from a parsed answer in 1.61 µs against 8.10 µs on Node 26.15.0 and in 57.5 µs against 77.0 µs on the Seeker: slots are kept as numbers where a number holds them exactly, and each table's state is made when `tables` is first read.

- Add `/introspection` to Artemis Core and the Kit adapter: read a landed transaction. `readArtemisTransaction` takes a `getTransaction` response in the base64, base58 or json encoding, or wire bytes, for legacy, version 0 and version 1 transactions, and returns every account with its role and the instructions the transaction ran, outer and invoked, as Kit's `walkInstructions` returns them. `nestArtemisInstructions` builds the call tree from the stack heights a node records, and `parseArtemisInstructions` names each instruction with a program client, invoked ones included. A version 0 message's loaded accounts must be exactly the ones its lookups ask for, from the node's answer or from the tables' contents; Kit accepts a different number and gives later accounts the wrong index. Checked against Kit on 600 generated transactions in every encoding and on devnet transactions; 93 seeded faults all failed the tests. A V0 swap with twelve invoked instructions is read from base64 in 21.8 µs against 280 µs for Kit on Node 26.15.0, and in 0.72 ms against 14.6 ms on Hermes on a Seeker.

- Add `/offchain` to Artemis Core and the Kit adapter: Solana off-chain messages, the text a wallet signs for sign-in and consent. Version 0 and version 1 messages and their envelopes are the bytes Kit 8.6.0 writes, and the objects have Kit's shapes. `artemisOffchainMessage` builds one from text and picks the smallest version 0 format; `signArtemisOffchainMessage` and the envelope signers take key pairs and message signers, refuse a signer that is not a signatory before anyone signs, and verify what a wallet returns before keeping it; `verifyArtemisOffchainEnvelope` reports missing, wrong and unexpected signatures in one call, without a promise and without WebCrypto. Reading is strict and whole. Where Kit and Artemis differ, Artemis keeps to the text that was signed: Kit drops a NUL and a leading byte order mark when reading and then refuses its own version 0 message, reads ill-formed UTF-8 as U+FFFD, accepts a version 0 signatory named twice, and checks only the signatories of the message inside an envelope. Checked against Kit on 3,000 generated and 3,000 damaged messages and on envelopes signed in both directions; 72 seeded faults all failed the tests. The tests pass on Hermes on a Seeker.

- Check and write a layout of one width in a single walk. `encode` composes the record in the bytes it returns; `write`, for layouts up to 4,096 bytes, composes it in a region the layout keeps, copies it across whole and clears the region, so a refused value still leaves the caller's buffer as it was. A layout whose width varies is sized and then written, as before, and its write no longer reads each field's property descriptor a second time. Bytes and refusals are unchanged: 7,500 generated values and 7,500 damaged ones over 2,500 fixed-width layouts give the same bytes and the same messages either way. Which of two faults in one value is reported can differ when one of them is only found by writing. The phone showed the need: on Hermes a property descriptor costs about a quarter of a microsecond, and the two walks made a 165-byte record of raw keys the one benchmark row where Kit 8.6.0 was faster (11.9 µs against 13.6 µs). It now takes 7.95 µs against 11.9 µs, and 7.74 µs against 10.6 µs into a caller's buffer; on desktop Node 26.15.0 the same two rows went from 1.02 and 0.902 µs to 0.512 and 0.312 µs. The desktop layout table and its raw samples were taken again.

- Make `createArtemisFetchRpcHost`, and so `createArtemisRpc(endpoint)`, work on React Native. Its `fetch` returns responses without a `body` stream, which the host refused. Such a response is now read as the platform's text, with the byte limit applied to the declared and the actual size, and a response that came from another origin than the endpoint's is refused, since that `fetch` follows redirects whatever it is asked. The endpoint is checked without the platform's `URL` class, which on React Native accepts any text and rejected valid addresses with an `@` in the query. An address with a space, control character or backslash is now refused on every platform. Checked over the real `whatwg-fetch` and `abort-controller` packages in the pinned script.

- Add a strict `'utf8'` format to `/text` in Artemis Core and the Kit adapter, and route every `utf8` layout field through it. A lone surrogate is refused instead of being written as U+FFFD, malformed bytes are refused instead of being repaired, and a NUL or a byte order mark survives a round trip; Kit 8.6.0's `getUtf8Codec` differs on each of the four. The platform's encoder and decoder are used only when they are present and behave, so results are the same on Node, Hermes and under React Native's polyfills.

- Fix `utf8` layout fields on Hermes, which has no `TextDecoder`: decoding threw. Fix them under a `TextDecoder` polyfill that ignores `fatal`, which returned repaired text for malformed account data.

- Fix valid strings being refused with "UTF-8 encoding size mismatch" on Node 26.15.0. Its `TextEncoder.encodeInto` stops one character short in an exactly sized destination when the text ends in a character between U+0400 and U+07FF and is long enough; 26 of 70 such sample strings were refused. A short write is now completed in place.

- Fix cancellation under React Native's `AbortController`, whose signal has no `reason` and no `throwIfAborted` and whose `abort()` ignores its argument. Signing with an abort signal threw a `TypeError`; plans, subscriptions, account watches and coalesced requests rejected with `undefined` or lost the caller's reason. Each now carries the reason given, or an `AbortError` when the platform kept none, and each entry point is tested against that controller.

- Add `hermes/`, a harness that runs the test files and benchmarks on Hermes on a connected Android device: a bundle built the way a React Native release build is (React Native 0.86.3's Babel preset, `hermesc -O`), run on the Hermes library React Native ships. Add `keys-engine.contract.cjs`, which folds 120 key pairs and signatures, 600 curve answers, 60 derived addresses and three signed transfers into one digest that must be the same on every engine.

- `bench-text.cjs` sizes its samples by time instead of a fixed count, so it finishes on an engine where one conversion takes minutes. `bench-plans.cjs` takes `--only` and `--rounds` for the same reason.

- Record the first results on a device: Hermes on a Solana Seeker, 21 test files and 132 tests passing, and the transaction, Base58, layout, RPC, plan and key benchmarks against Kit 8.6.0's React Native build, with raw samples under `hermes/results/`. Kit was faster on one kind of row, encoding a record of raw keys, until the change above; the layout results were then recorded again.

- Add a `/confirmation` entry point to Artemis Core and the Kit adapter: sending a signed transaction and following it to a verdict, without Kit and without a WebSocket. `createArtemisConfirmationTracker` takes the Artemis RPC object or Kit's and offers `sendAndConfirm`, `sendAndWatch`, `send`, `confirm`, `watch` and `airdrop`, covering Kit's `sendAndConfirmTransactionFactory`, its durable nonce twin, `sendTransactionWithoutConfirmingFactory`, `airdropFactory` and the waits of `@solana/transaction-confirmation`. Every pending transaction shares one `getSignatureStatuses` request and one block height reading; a transaction the node does not know is sent again while its lifetime is open; `expired` and `nonce-invalid` are reported only once a node past the end of the lifetime does not know the signature; a failure is reported at the commitment asked for; a failed request is retried and a wait ends as `unreachable` only after a minute without an answer; a first send that gets no reply is followed. Subscriptions from `/realtime` or Kit's `rpcSubscriptions` are optional and end a wait early. `createArtemisTransactionMessageSender` is the function a plan executor runs: it gives each message a shared blockhash, signs, records the signature, sends and confirms, and has a path for wallets that send what they sign. Endings other than success are `ArtemisConfirmationError` with a reason. Tests run the tracker and Kit 8.6.0's send-and-confirm on a scripted cluster, with an opt-in devnet check that sends nothing and an opt-in run against a local validator.

- Add a `/plans` entry point to Artemis Core and the Kit adapter: a transaction planner and executor over Kit's instruction plan, transaction plan and plan result objects, without Kit. `createArtemisTransactionPlanner` returns the transaction plans Kit 8.6.0's planner returns for the same input, and `planArtemisTransactions` returns them without a promise. The planner keeps a running size for each open transaction instead of compiling a message for every fit question, takes Kit's message packers and update hook, and adds `addressesByLookupTableAddress` and a `computeUnits` budget. `artemisInstructionsPackerPlan` stops at the 64-account and 12-signer limits of a version 1 message, where Kit's list packer throws and fails the plan. `createArtemisTransactionPlanExecutor` adds `maxConcurrency`, `executeTransactionMessagesAtomically` for groups that must land together, and `remainingArtemisTransactionPlan`, the plan of what failed or never started. Add `createArtemisKitTransactionMeter` to `/transaction`, the running size the planner is built on, and `bench-plans.cjs`.

- Add `/programs`, `/codama` and `/solana-programs` entry points to Artemis Core and the Kit adapter. `defineArtemisProgram` compiles a program client from a definition held as data, on the layout engine: instruction builders with account and argument defaults (fixed values, payer and identity, other inputs, derived addresses and bumps, conditions and resolver functions), remaining accounts and byte deltas; `identifyInstruction` and `parseInstruction` from a discriminator table; account types with `encode`, `decode`, the fetch family and `find`; synchronous derived addresses; and `findError`, which names the program error behind a failed transaction in the forms a node, the Artemis RPC or Kit reports it. `artemisProgramFromCodama` reads a Codama IDL into a definition at run time and refuses by path what it cannot express. System, Token, Associated Token, Compute Budget, Memo, Address Lookup Table and Stake are bundled as data written by `build-solana-programs.cjs` from their published IDLs at pinned commits and SHA-256 digests, and build, parse and identify the same instructions as the generated `@solana-program/*` clients for Kit 8.6.0. Token-2022's mint and token account types are not read. Add `bench-programs.cjs` and an opt-in devnet simulation.

- Add `/rpc-api` and `/accounts` entry points to Artemis Core and the Kit adapter. `createArtemisRpc` is the Solana RPC API in Kit's calling shape over an endpoint, a raw-text host or a transport: 54 typed methods, a generic `request` that also takes named parameters, Kit's default commitment and integer overflow rules, and request coalescing for any source. Each method's numeric paths are compiled once and a response is read a single time from its text; results are deep-equal to Kit 8.6.0's. `/accounts` reads accounts through a compiled layout over that object or Kit's: decoded records, any number of addresses behind one slot floor, single fields fetched as a `dataSlice`, and `getProgramAccounts` filters written from the layout's size, constants and field values. Layouts gain `encodeField` and `getConstants`. Add `bench-rpc-api.cjs` and an opt-in devnet comparison with Kit.

- Fix the nightly devnet workflow, which had failed at Android SDK setup since the `tools` package was retired: name the packages, as `ci.yml` does.

- Add `/keys` and `/signers` entry points to Artemis Core and the Kit adapter. `/keys` implements SHA-256, SHA-512, Ed25519 key pairs, signing, verification by the validator's strict rule, program-derived addresses and 64-byte Base58 signature text in synchronous JavaScript, with no WebCrypto and no bigint arithmetic; keys, signatures and addresses equal what Kit 8.6.0 obtains from WebCrypto. `/signers` produces Kit's signer shapes, signs compiled transactions synchronously, signs a transaction message with the signers it carries in Kit's order, and adds `verifyArtemisKitTransaction`, which reads the signer addresses from the message bytes. Add `bench-keys.cjs` and an opt-in devnet check in which a node accepts a signature made here and refuses it after one bit changes.

- Add program account and instruction forms to binary layouts in Artemis Core and the Kit adapter: an `address` scalar (32 bytes on the wire, Base58 text in the record, usable as a canonical map or set key), length prefixes of u8, u16, u32, u64 or shortU16, remainder bytes, text and arrays, NUL-padded fixed text, options in a fixed slot or with zero meaning absent as the token programs store authorities, trailing options, u16 and u32 union tags, named enums, tuples, constants and padding. `matchesConstants` checks a discriminator without decoding. Generated layouts match the equivalent Kit 8.6.0 codec compositions byte for byte. A fixed array of length zero and a tagged option around a zero-width item now report a fixed size, as Kit does. Add `bench-layout.cjs` and an opt-in devnet check that finds token accounts through layout offsets and compares them with the node's parsed view.

- Add a `/transaction` entry point to Artemis Core and the Kit adapter that compiles, measures, encodes, decodes and decompiles Kit transaction message objects with results identical to Kit 8.6.0 for legacy, V0 and V1, without importing Kit. Address order follows Kit's collation without `Intl`. Compress V0 messages by wire bytes instead of first match, reusing tables a message already references. Reject four inputs Kit compiles into unusable bytes.

- Fix greedy lookup-table selection keeping a table that later picks covered completely, which stopped legacy/V0 preparation with a byte accounting error on valid input when 13 or more tables overlapped. Selected tables now each load at least two accounts of their own. Expose the selector as `selectArtemisLookupCoverage`.

- Replace the fixed-width address codec with a table-driven one. Same results and error messages on 800,000 compared inputs; decode about 19 times and encode 8 to 9 times faster than the previous codec on the test machine.

- Add `bench-transaction.cjs`, which times transaction compile, measure, encode, decode, decompile and compression against the installed Kit and reports V8 heap allocation per call on Node 24 and later. Check in raw samples for the transaction, JSON, Base58 and subscription benchmarks. Add `ARTEMIS_TEST_CONCURRENCY` to `verify.sh` for machines short of memory.

- Add heartbeat probes for quiet subscription sockets and `watchArtemisFinalizedAccount`, which resubscribes after a gap and refreshes from a finalized snapshot. Share one Kit publisher among equivalent requests so each notification is transformed once. Add legacy and V0 packet inspection, 256-bit integers and floats in binary layouts, per-call caching of repeated JSON keys and strings in the encoder, and lookup selection split by account overlap. The Kotlin `AltOptimizer` scores table subsets from the compiled layout instead of recompiling each one.

- Add on-demand WebSocket pooling to Artemis Core and the Kit adapter. Equivalent subscriptions share one registration across the pool. Cancellation releases pending connections, and a dropped socket reports a gap only to affected consumers. Fix lease cleanup when a Kit plan fails after requesting a subscription.

- Add a Kit subscriptions transport served by one Artemis realtime session. Kit keeps its request and notification transformers and its iterator; the socket, lossless JSON, coalescing and retirement come from the session. Add lease readiness, and compare slot notifications with Kit's default subscriptions on a live cluster in the opt-in check.

- Fix V1 limit resolution on live clusters: a gate address that is funded but not yet owned by the Feature program now reads as inactive instead of failing the whole refresh. Add opt-in live checks for limit resolution and for the realtime subscription session over a real WebSocket.

- Add an independent lossless realtime subscription session with canonical request coalescing, per-consumer bounded leases, exact identifiers, reference-owned retirement and explicit notification-gap failures. Include a standard connected WebSocket host and deterministic lifecycle contracts without new runtime dependencies.

- Resolve V1 account limits from a finalized feature-account batch scoped to a trusted RPC route and expected genesis hash. Preserve exact activation slots, reject stale or regressing snapshots, pin the final 4.5.0 gate identity, and keep the packet-size draft independent.

- Add independent V1 transaction inspection with a private wire snapshot, compact instruction offset index, exact framing and explicit policy bounds. Preserve original signed bytes and full-width resource values; qualify 96-account and 8192-byte future-policy fixtures without changing active defaults.

- Add a bounded Base58 format to the standalone text codec for signatures and whole transactions, converting through 16-bit limbs without bigint. Compare it with a bigint reference locally and with Kit 8.6.0's Base58 codec in the pinned script, and add an opt-in benchmark.

- Add bounded canonical map/set layouts and required sentinel arrays to the compiled binary engine. Prepare sorted entry schedules once per encode, preserve owned collection keys, and validate nested sentinel collisions before exposing caller-owned writes. Cover independent collection wire and boundary fixtures.

- Compile dependent array and byte lengths from preceding unsigned fields, eliminating repeated length prefixes for layouts that already carry counts. Add explicit u8 discriminated unions, fixed-size inference and bounded regression fixtures without external codecs or resolver callbacks.

- Add bounded, host-independent Base64, Base64url and hexadecimal codecs with optional native typed-array acceleration, canonical input policy, explicit odd-hex compatibility and validated direct destination writes. Stage both packages from one source and cover exhaustive byte pairs, offset and malformed input cases.

- Add compiled binary layouts to the peer-free core: bounded cursors, exact sizing, signed/unsigned integer widths through 128 bits, canonical compact-u16, strict tags and UTF-8, nested arrays/structs, and projected fixed-offset fields. Add aggregate work limits, copy/borrow ownership and independent golden tests.

- Stage upstream-neutral Artemis Core as a separate private npm package with no dependency or peer declarations. Emit shared address, legacy/V0, V1, RPC and JSON source surfaces in CJS/ESM with local structural types; retain the optional Kit signer adapter separately. Add offline isolation, type and source-equality gates.

- Add independent legacy/V0 prepared wire compilation with canonical compact lengths, explicit account ordering and cost-aware lookup selection. Optimize actual wire bytes with bounded exact subset selection or greedy fallback, retain only owned prepared bytes, and bind fresh lifetimes into unsigned outputs. Add legacy fixture and exhaustive lookup-cost regression coverage.

- Add an independent 32-byte Solana Base58 address/lifetime codec using bounded five-digit arithmetic chunks, with canonical width validation, no runtime imports and bigint-reference regression coverage.

- Add explicit prepared legacy ComputeBudget migration into V1 resource fields. Validate source instructions, reject ambiguous forms, recalculate priority fees from the final compute limit using exact u64-bounded bigint arithmetic, and require explicit opt-in for heuristic resource defaults. Retain the strict normalized compiler and add byte, fee and mutation regression tests.

- Prepare reusable V1 account and instruction wire segments once, with independent lifetime/resource binding and fresh unsigned outputs. Prepared measurement needs only scalar counts and config width; one-shot measurement skips instruction-index lists. Add snapshot isolation, exact packet boundary, config-mask and repeated-materialization tests and a warm-path benchmark.

- Add a standalone byte-oriented V1 compiler and exact signed-footprint measurement to the private Kit adapter staging package. Share one wire allocation between message and signature views; preserve the native account ordering and explicit V1 resource policy. Include a pinned Kotlin byte vector and deterministic structural oracle tests. No new runtime dependencies or package publication.

- Reduce lossless RPC parsing overhead with direct validated string slices, ordinary-integer fast paths and safe own-property writes. Preserve duplicate-key and prototype safety; add deterministic codec regression tests and a warmed, alternating-order benchmark against a pinned previous codec or installed upstream Kit RPC codec.

- Standalone Kit adapter adds a separate host-independent RPC transport export, explicit lossless codec, strict response correlation, bounded text and abort propagation. No automatic replay; upstream type qualification remains pending.

- Add optional streaming Fetch and native Android raw RPC hosts for the standalone transport. Preserve original JSON text across React Native, enforce UTF-8 byte bounds and forward cancellation to the HTTP call without reconstructing request IDs. No new runtime dependency. Native compilation and device qualification remain pending.

- Extract the shared JVM MWA protocol artifact: move six crypto, framing and wire-value sources and their six tests without changing package names or source bytes. Native walletlib no longer ships the full dapp client, RPC, transaction or NFT modules. Keep the client only for cross-role test coverage. Add resolved production dependency boundary checks, Maven metadata and BOM alignment.
- Stage a private, host-independent Kit signer package from the same implementation used by the React Native entry point. Pure typed-array Base64 handling removes the Kit adapter's Buffer import, and explicit bridge injection removes its React Native runtime import. No production npm dependencies; Kit 8.6 is an optional type peer. Fifteen local Node contracts passed, including 8,192 message widths and CJS/ESM staging; local offline installation added only the adapter. Actual Kit type conformance and native integration remain release gates.

- Native historical transaction inspection: fetch a base64 receipt once, preserve exact signed legacy/V0/V1 bytes, verify all required signatures and the requested ID, distinguish unavailable receipts from unavailable metadata and inspect V0 account ordering using recorded loaded addresses. Expose declared roles and lookup provenance, not a validator lock or inclusion attestation. The isolated account-layout helper passed 20,000 randomized cases; full receipt integration remains pending.
- Opt-in unsigned contextual balance, account and multi-account reads with exact u64 slots, numeric minContextSlot encoding, local floor enforcement before payload decoding and explicit missing-context errors. Preserve null account positions and require a single 1-to-100-account snapshot response. The isolated slot-floor helper passed 100,000 reference comparisons; full RPC integration remains pending.

- Native HTTP submissions and unknown methods use a single-dispatch retry boundary and one-shot request bodies. TxEngine owns exact-byte rebroadcast. Preserve possible delivery across subsequent rejections; do not sign a replacement after observed expiry and missing history. Require correlated structured preflight evidence for automatic blockhash refresh. Signature-status responses must retain cardinality and an execution outcome; processed failures wait for confirmation. The isolated recovery state check passed all 64 three-attempt evidence histories.
- Optional scoped RPC deadlines and reduced attempt budgets, sharing transport and request IDs with the parent client. Native OkHttp requests cancel with the coroutine; custom blocking transports must cooperate with interruption. The deadline helper passed 16,384 attempt-budget combinations and cancellation checks. HTTP loopback and full integration tests remain pending.

- Optional incremental resource-aware transaction packing: explicit compute and loaded-account ceilings, per-transaction reserves, overflow-safe totals and strict missing-estimate handling. The policy participates in sequential, parallel, atomic and packed planning without altering signed-message resource settings.
- Native program-and-discriminator resource-profile lookup for generated and manual instructions. Registration rejects overlapping prefixes; lookup borrows instruction bytes. Cost estimates are supplied by the application. Isolated arithmetic and lookup reference checks passed; generated-client and planner integration tests await full CI.
- Propagate independent task cancellation through the bounded plan dispatcher and stop new admissions; preserve structured sibling cleanup instead of hanging on a missing completion. Cancellation is not a definite send failure.
- Route proposed Cloudbreak getTokenAccountsByMint and Superbank getTransactionsForAddress query extensions without changing the 31-method standard migration partition. Raw calls only; deployed service qualification remains pending.

- Native V1-first AUTO defaults in TxConfig and ArtemisClient, retaining explicit legacy/V0 and V0-first selection. Wallet negotiation still restricts advertised formats. Provisional simulation reserves a future price-derived V1 fee field before format choice.
- Incremental V1 topology summaries reuse accepted account sets across candidate probes in sequential, parallel and packed planning. Full compiler measurement remains the fallback for inline budget, nonce and alternate-format cases. Shared validation and config resolution prevent drift. Isolated randomized probe checks passed; native integration and competitive qualification are pending.
- Explicit RPC 2.0 account/history/live routing preset for the 31 proposed moved methods. Endpoint-method observations are bounded and expiring; correlated method-not-found can redirect an allowlisted read within its configured route. Read batches partition and restore input order, cross-endpoint writes fail before dispatch, unsafe batches do not replay, and rate budgets are reserved atomically. No assertion of RPC 2.0 deployment conformance.

- Walletlib independently advertises Solana transaction V1; unsupported compatibility configuration tokens fail rather than masquerading as V0 or legacy. Decode MWA Base64 transaction signatures at the protocol boundary and return canonical Base58 IDs to native callers. Validate response cardinality. Negotiated modern MWA sessions recognize mandatory sign-and-send even when omitted from optional feature lists.
- Forward wallet confirmation and batch sequencing options. Stop subsequent chunks after a failed or uncertain send, retain valid partial IDs reported by the wallet and reject error-bearing outcomes in WalletSession and the compatibility bridge. A local broadcaster returning only a signature does not prove confirmation. Wire-value codec checks passed in isolation; full Android and compatibility suites remain unqualified.

- Correct local MWA association roles: the dapp connects to the wallet's loopback listener using the standard path and negotiates binary or Base64 transport. One native frame engine replaces duplicate local framing; writes use bounded reusable buffers. Ordered request emission, explicit queue limits, request deadlines, strict encrypted-response handling and typed wallet errors prevent silent hangs and miscorrelation. External-wallet and full Android conformance remain unqualified.

- V1 footprint analysis shares configuration and structural validation with compilation, measuring candidates without ordering keys or constructing compiled instructions/index buffers. The isolated scan passed 10,000 randomized equivalence checks; full compiler/engine regression and an opt-in JVM allocation/latency workload are included.
- Sol4k transaction compatibility now uses retained native wire snapshots, canonical decoding and signer-address slots. `TransactionMessage.newMessage` builds V0 as upstream does; `newV1Message` and `VersionedTransaction` cover native V1. V0 lookup contents are required for an editable projection, not for round-trip serialization. Legacy `Transaction` remains legacy-only. The API snapshot and focused regression fixtures were updated; full conformance is pending.

- Dependency-free Codama 1.x fixed-layout Kotlin renderer: typed native instruction builders, exact-size instruction encoding, checked borrowed account views, multi-byte field discriminators and deterministic schema digests. Compatible with the supported subset of Hopper Codama exports. Seven generator tests passed; generated Kotlin integration coverage is added to the existing native JVM gate. Unsupported schema nodes fail explicitly.

- Native bounded `WireView` / `WireCursor`, borrowed SPL Token and Token-2022 mint and holding views, full u64 field reads, and direct TLV extension lookup without building a list. Isolated JVM reference comparisons and truncation checks passed.
- Exact unsigned RPC account, balance, token amount and mint-supply APIs. Legacy signed monetary APIs reject overflow, the rent epoch sentinel retains its raw bits, and account equality includes payload and metadata. Base58/base64 data tags are respected.
- Sol4k account and balance adapters share the native unsigned parser instead of duplicating decoding. Core and Token-2022 JVM tests are included in normal CI and the publish gate. Full RPC and compatibility qualification is pending.

- Optional React Native `/kit` partial and sending signers for Kit 8: native compiled-message assembly, exact signature-slot validation, signer identity checks, strict response validation and independent legacy/V0/V1 capability negotiation. Correct MWA transaction batch limit and response cardinality checks.
- Compiled submission validates the full batch before broadcast and forwards the minimum RPC context slot as a decimal string across the bridge. Outcomes preserve locally known transaction IDs; stop after uncertain acknowledgement, do not rebuild the transaction or discard recovery inputs. Eleven Node bridge contract tests pass; native and Kit type conformance remain pending.
- Native `V0Migration.toV1` remaps resolved lookup-table indexes into inline V1 account groups, retains original signer and account roles, lifts supported compute-budget instructions, rejects ambiguous implicit limits and requires a caller-selected lifetime and new signatures.
- Strict compiled-message signing checks account and program indexes, duplicate account layouts, V1 resource configuration and active size limits. Signature slots are assembled in one pass. Priority-fee rounding avoids overflow at the signed 64-bit boundary.

- Canonical compact-u16 codec shared by legacy and v0 decoders. Rejects aliases, overflow and truncated lengths; serializers calculate exact initial capacity.
- Decoded native legacy transactions retain original account ordering, unused accounts and signatures until edited. Account indexes are built from public keys rather than repeated string encoding and scans.
- V0 lookup-table resolution orders all writable addresses before readonly addresses across tables.
- Wallet format negotiation independently detects legacy, v0 and v1 support. Wallet sessions prefer v1 when advertised and retain explicit format restrictions.
- `TransactionFootprint` separates structural candidate measurement from wire serialization. `TxConfig.v1Limits` shares active limits between planner and engine; defaults remain at the current protocol limits.
- Parallel planner packing scores marginal serialized bytes and accounts. Packed writes probe exponentially and refine within the failing bound; nested packed descendants are planned without flattening them into atomic groups.
- Bounded transaction-plan dispatcher with linear-size fork/join dependencies, stable result ordering, per-plan account admission policies, serialized external approval and fail-closed shared durable nonce sequencing. Isolated JVM dispatcher smoke checks passed; full integration qualification pending.
- Strict JSON-RPC envelope correlation and batch cardinality checks reject mismatched or duplicate IDs, malformed error objects and invalid result/error combinations without transport replay. Valid application errors no longer trip endpoint health. Native transaction sends retain the original context slot and classify malformed acknowledgements as uncertain, preserving the expected transaction ID.
- Original blockhash context slot reaches wallet submission without an unrelated slot lookup. Concurrent cache misses share one refresh; commitment levels remain separate.
- External signer responses reject unauthorized message changes; a deliberate validation overload supports application-approved changes.
- RPC acknowledgements must match the locally known signature. Wallet-controlled submission can opt into confirmed receipt verification with `TxConfig.verifyWalletSubmission`; signature, exact message bytes and execution status are checked before success, and integrity failures retain the known signature without resubmitting.
- Sol4k 0.9.0 migration work: transport and headers, simulation error logs, structured JSON-RPC errors, blockhash context, nullable fees and full-width account balance/rent epoch values. Full parity remains unqualified.
- `CompiledSubmissionOutcome.error` carries why a submission is uncertain: the node's answer, the transport failure, or a mismatched acknowledgement. The state stays `UNCERTAIN`, since an earlier delivery of the same bytes may have been accepted. `errorInfo` summarizes it as a kind, code and message that are safe to log, and the React Native `/kit` sending signer exposes that as `outcome.error`; a transport failure is named by type only, so an RPC URL never crosses the bridge.
- A JSON-RPC error answered with a null ID, as servers send for a request they could not read, is raised as `RpcResponseException` with the server's code and message when it answers a single request. A null ID with a result, and any null ID inside a batch, are still protocol errors.
- Maven and npm development version aligned at `2.4.0-dev.0`; native bridge reads the npm manifest. Local staging is non-publishing and remote publication requires an explicitly approved stable version.

### Existing V1 development changes

### Added

- v1 transaction format (SIMD-0385): `MessageV1`, `TransactionV1`, `V1TransactionConfig` and `V1MessageCompiler` in `artemis-vtx`. Up to 4096 bytes and 64 accounts with no address lookup tables; priority fee, compute unit limit, loaded-accounts limit and heap size are carried in the message header.
- `V1MessageCompiler` takes the same `Instruction` list as legacy and v0. ComputeBudget instructions in the list are moved into the header, and the compute unit and loaded-accounts limits are filled in when nothing sets them. v1 defaults both to zero, which fails any transaction that runs a program.
- `WireTransaction`: one decoder for legacy, v0 and v1 bytes. Reads the fee payer, signers, instructions and compute budget the same way for every format, adds signatures by public key, and re-serializes the original message bytes so existing signatures stay valid.
- `TransactionVersion` in `artemis-tx` for format detection, and `Message.deserialize` for legacy messages.
- `ComputeBudgetSettings`: reads compute budget settings out of an instruction list and writes them back as instructions or as a v1 header.
- `TxEngine` builds v1 with `TxConfig(version = TxVersion.V1)`. `TxVersion.AUTO` chooses among permitted formats with configurable V1 preference. For v1 the engine sizes the compute unit and loaded-accounts limits from the simulation.
- `TxEngine.buildUnsigned` and `TxBuilder.buildUnsigned` return the transaction the pipeline would sign, without sending it.
- `TxConfig.priorityFeeLamports`, `loadedAccountsDataSizeLimit`, `autoResourceLimits` and `resourceLimitMarginPercent`.
- `TransactionSimulationResult.loadedAccountsDataSize`.
- Seed Vault `TransactionValidator` and `TransactionIntentDecoder` read v1 messages and report the fee a v1 transaction states.
- Instruction plans: `InstructionPlan` describes what runs in order, in any order, atomically, or as data written in chunks; `TransactionPlanner` (from `TxEngine.planner`) packs it into transactions that fit, sizing each candidate with the engine's own compiler, compute budget, nonce and lookup tables; `TxEngine.execute(plan, ...)` sends it, waiting for each step of a sequence and sending parallel branches together. V1 can combine more chunked writes within its larger packet limit.
- `TxEngine.prepare` runs every stage before signing (blockhash, format, simulation, v1 limit sizing) and returns the unsigned transaction, for wallets that sign and send themselves.
- `WalletSigning` accepts what a wallet hands back for a transaction, the signed transaction or a bare signature, and verifies it against the message before use.
- `WalletSession` sends through the wallet with `sign_and_send_transactions` when the adapter supports it, as MWA 2 recommends: the engine prepares and simulates, the wallet signs and submits with `minContextSlot`, and the outcome is confirmed by signature. `fromAdapter(adapter, engine, sendThroughWallet = false)` keeps signing only.
- Jito block engine client: `sendBundle`, `sendTransaction` (with `bundleOnly`), `getTipAccounts`, `getInflightBundleStatuses` and `getBundleStatuses`; `JitoTips` builds and reads tips; `landBundle` raises the tip on each attempt and only rebuilds once the previous attempt can no longer land. `OkHttpTransport` for JVM and Android.
- `Ecvrf` (RFC 9381 ECVRF-EDWARDS25519-SHA512-TAI, checked against the RFC's vectors) and edwards25519 arithmetic in `artemis-privacy`; the gaming VRF runs on it.
- `RentSchedule` and `RpcApi.getRentSchedule()`: read the Rent sysvar once and price any account size locally, matching `getMinimumBalanceForRentExemption`.
- `AdvancedNftOperations.planBatchMint` returns a batch of NFTs as an instruction plan, so the planner packs as many whole mints into each transaction as fit. A batch can mint into a sized or unsized collection and take its mint keypairs from the caller.
- Token-2022: `GroupPointer` and `GroupMemberPointer` mint extensions, `rentExemptMinimum`, and `validateExtensions` refusing the extension pairings the program refuses (non-transferable or transfer fee with confidential transfer).
- Devnet suites: `DevnetClusterTests` checks v1 encoding, measured limits, token programs, planning and fees by simulation and spends nothing (`ARTEMIS_DEVNET_LIVE=1`); `DevnetTransactionTests` sends real transactions from a funded key (`ARTEMIS_DEVNET_KEYPAIR` or `DEVNET_WALLET_SEED`); `JitoBlockEngineTests` makes read-only calls to the block engine (`ARTEMIS_JITO_LIVE=1`). `DevnetToken2022Tests` and `DevnetNftTests` simulate extension mints and NFT batches and decode the resulting accounts.

### Changed

- `TxEngine` no longer signs a replacement transaction unless the first one can no longer land. A dropped connection or RPC timeout resends the same signed bytes. A confirmation timeout returns `TxResult.ConfirmationFailed` with the signature to check. A replacement is built only when the node rejects the blockhash before accepting the transaction, or when the chain has passed the blockhash's last valid block height. A transaction that lands and fails on chain is reported as `TransactionExecutionException` and is not retried.
- `getTransaction` and `getBlock` default to `maxSupportedTransactionVersion = 1`. With the old default of 0 a node answers error -32015 for any v1 transaction, and for any block containing one.
- `BlockhashCache` defaults: refresh every 5 seconds, maximum age 10 seconds (were 30 and 60). A blockhash is valid for 150 blocks, which is about 30 seconds at current slot times.
- `Transaction.from`, the web3-solana compat `Message.from` / `Transaction.from` and the sol4k compat `Transaction.from` / `VersionedTransaction.from` refuse versions they do not read and name the version in the error. They used to read a v1 transaction with the legacy or v0 layout.
- `TxEngine` reports a v0 transaction over 1232 bytes as `TransactionTooLargeException` before simulating or sending it.
- Rent defaults follow mainnet's current 5,080 lamports per byte: `AdvancedNftOperations.MINT_RENT_EXEMPT_LAMPORTS` and the `Artemis.createMint` default are 1,066,800 (were 1,461,600), and `rentExemptMinimum` uses 5,080 per byte. Devnet charges 2,575; use `getRentSchedule()` to pay what a cluster asks.
- `Token2022Extensions.setTransferFee` no longer takes an epoch, which the instruction does not carry. `configureConfidentialTransferAccount` takes the proof account and an optional record account.
- `BatchMintResult.estimatedFee` is replaced by `mintSigners`, the mint keypairs that must sign. `updateDynamicMetadata` takes the current `DataV2` and changes only its URI.

### Fixed

- `JitoBundleClient` never contacted the block engine: submission always reported success with an invented slot, simulation always passed, and status came from a local map. It now uses the block engine's API, and refuses a bundle that pays no tip, which the block engine would drop without an error.
- `artemis-privacy` and `artemis-gaming` cryptography was built from hashes and XOR, and verification only checked lengths. Ring signatures (now bLSAG), Pedersen commitments and range proofs, stealth addresses, memo key agreement, the VRF, game state signature and Merkle proofs are now real constructions. Proof types that cannot be checked are rejected instead of accepted. `RandomBeacon.nextInt` returned only 0 or 1.
- Seed Vault and the local signer signed a transaction's wire bytes instead of its message, so the signatures were invalid. `SendPipeline` and `NlpExecutor` handed wallets bare message bytes, which MWA and Seed Vault refuse, and the NLP executor assumed one signer and never checked the signature it got back. NLP simulation sent a message where the node expects a transaction.
- `TxEngine` simulated by serializing a transaction that had no signatures yet, which threw, so the default pipeline with `simulate = true` could not complete. It now simulates the unsigned wire bytes.
- `TxEngine.estimateFee` passed a transaction to `getFeeForMessage` and always returned null. It now passes the message.
- `TxEngine` with a durable nonce placed compute budget instructions ahead of `AdvanceNonceAccount`. The advance instruction is now first, as the cluster requires.
- Durable nonce: `advanceNonceInstruction` wrote a 1-byte instruction index where the System program expects 4 bytes, and `parseNonceAccount` read the authority and nonce from the wrong offsets.
- `V0MessageCompiler` could order a readonly signer ahead of a writable signer, which the header counts then described incorrectly.
- `AltPlanner` loaded an address twice when two selected lookup tables both contained it.
- Program and sysvar ids that did not decode to 32 bytes or did not exist on chain: Memo v1, the RecentBlockhashes sysvar (in `SolanaPrograms`, `SystemProgram`, `TxEngine` and `DurableNonce`), the ComputeBudget id in `AdvancedTransactionBuilder`, Candy Guard, Bubblegum, MPL Core, and one Jito tip account. The invalid Memo v1 id made `SolanaPrograms` fail on first use.
- Token-2022 extension instructions used wrong tags or left out the sub-instruction byte, so the program rejected them or ran a different instruction: transfer fee, memo transfer, CPI guard, interest-bearing, non-transferable, permanent delegate, default account state, immutable owner, close authority, the metadata and group pointers, and confidential transfer setup. Each is now checked on devnet. `InitializeMint2` no longer passes the rent sysvar, and `calculateMintSpace` adds the two bytes the program requires when a mint would be 355 bytes.
- `Token2022Tlv.ExtensionType` numbered MetadataPointer as 16 rather than 18 and the group types two or three places off. It now matches the program through PausableAccount (27).
- NFT batch mints could not be signed or run: each mint was a PDA, the token account was created before the mint was initialized, and the mint had no freeze authority, which a master edition requires. `updateDynamicMetadata` overwrote the name, symbol, royalty and creators when changing the URI.
- `RpcEntityResolver` shipped a validator table whose entries were not real vote accounts. It now takes the table from the caller.

## 2.3.2 (2026-05-12)

Final client compatibility sweep for the 2.3.x line.

### Added

- Metaplex Android/KMM `candyMachines` compat bridge for Candy Guard `mint_v2` instruction building, including typed resolved-account inputs, remaining-account support, and Candy Machine authority PDA derivation.

### Changed

- Narrowed the Metaplex Android/KMM compatibility boundary: NFT read, tokens, DAS, selected metadata builders, and Candy Guard `mint_v2` instruction building are covered; Auction House, legacy CMv2, and full Candy Machine lifecycle mutations remain explicitly out of claim.

## 2.3.1 (2026-05-02)

Final client-SDK compatibility hardening pass before Maven Central / npm publish.

### Added

- Final Solana Mobile client compatibility audit documenting exact upstream pins, tested drop-in client surfaces, and hard platform boundaries.
- `web3-solana` compat tests for Artemis-backed program helpers and `Message.Builder` compilation.
- `rpc-core` compat tests for JSON-RPC request serialization, typed result/error decoding, model shapes, and `SolanaRpcClient` constructors.
- MWA common and Seed Vault compat tests so protocol constants and client shim types are covered by runtime tests plus API snapshots.

### Changed

- Expanded `com.solana.programs.TokenProgram` compat routing for existing native Artemis SPL Token builders: `initializeMint2`, `initializeMint`, `approve`, `revoke`, `burn`, `closeAccount`, `transferChecked`, and `syncNative`.
- Expanded CI, release, and local verification gates to run MWA common, MWA clientlib, MWA walletlib, Seed Vault compat, web3-solana, rpc-core, Sol4k, solana-kmp, and Metaplex Android compat tests.
- Regenerated compat API snapshots for the intentional public-surface changes.
- Tightened React Native MWA wrapper behavior: relative icon paths are rejected before native initialization, and unsupported platforms now fail with clear wallet errors instead of native-module TypeErrors.

### Documentation

- Reframed public claims around client SDK replacement, not Solana Mobile Stack platform replacement.
- Documented that MWA protocol, wallet apps, Seed Vault custody, Solana Mobile OS services, and on-chain programs remain outside Artemis's replacement scope.
- Landing copy updated to the same client-layer framing and the 2.3.1 version.

## 2.3.0 (2026-04-24)

Major React Native bridge rewrite, full upstream Mobile Wallet Adapter 2.0
parity, and a superset of the official Solana Mobile RN surface.

### Added

- **Android RN bridge full MWA surface.** Every MWA 2.0 verb exposed as a
  native method with structured `WritableMap` / `WritableArray` results.
  No JSON stringification across the bridge. Methods: `connect`,
  `connectWithFeatures`, `connectWithSignIn`, `reauthorize`, `deauthorize`,
  `getCapabilities`, `cloneAuthorization`, `signTransaction(s)`,
  `signAndSendTransaction(s)` with per-slot batch results,
  `signMessage(s)`, `signMessagesDetached`.
- **RN realtime.** `Realtime.onAccountChanged`, `Realtime.onSignatureConfirmed`,
  and `Realtime.onState` stream `ConnectionState` transitions with epoch
  counters, endpoint, attempt, and reason fields. Backed by
  `RealtimeEngine` with deterministic resubscribe and endpoint rotation.
- **RN RPC expansion.** `getAccountInfo`, `getMultipleAccounts`,
  `getTokenAccountsByOwner`, `simulateTransaction`, `sendRawTransaction`,
  `getSignatureStatuses`, `getSlot`, `getBlockHeight`,
  `getMinimumBalanceForRentExemption` wired to `RpcApi`.
- **RN DAS.** `dasAssetsByOwner`, `dasAsset`, `dasAssetsByCollection`.
  Helius primary with RPC fallback via `CompositeDas` + `RpcFallbackDas`
  when no DAS URL is configured.
- **RN compute budget.** `computeBudgetSetUnitLimit(units)` and
  `computeBudgetSetUnitPrice(microLamports)` return structured
  `InstructionShape` objects ready to fold into `@solana/web3.js`
  transactions.
- **RN PDA + ATA.** `findProgramAddress(seedsBase64, programId)` returns
  `{ address, bump }` through `Pda.findProgramAddress`;
  `getAssociatedTokenAddress(owner, mint, tokenProgram?)` matches the
  `@solana/spl-token` shape.
- **RN cross-platform crypto.** `base64ToBase58`, `base58ToBase64`,
  `isValidBase58`, `isValidSolanaPubkey`, `isValidSolanaSignature`,
  `base58EncodeCheck`, `base58DecodeCheck`, `sha256`,
  `cryptoGenerateKeypair`, `cryptoSign`, `cryptoVerify` on both Android
  and iOS. Previous revision had these on iOS only.
- **`transact(wallet, block)` helper** matching
  `@solana-mobile/mobile-wallet-adapter-protocol-mobile` shape. Opens a
  session, runs the block, and disconnects even if the block throws.
- **iOS Swift module rewrite** from broken static methods to proper RN
  instance methods with promise resolvers. `.m` bridge file realigned.
- **RN smoke harness** at `tests/RnSmokeApp.tsx` that drives every MWA
  verb against a live wallet with no mocks.

### Changed

- RN npm package `@selenus/artemis-solana-sdk` and its Android native
  dependencies now pin to the same version through a single
  `artemisVersion` Gradle ext property. No more drift between the npm
  version and the native Maven coordinates.
- Seed Vault auth tokens flow as `string` end to end across TS
  declarations, JS wrapper, Android bridge, and upstream contract.
- `signTransaction` on the bridge routes through
  `MwaWalletAdapter.signMessages` which maps to the wallet's
  `sign_transactions` RPC. Previous revision used `signArbitraryMessage`
  which produced detached signatures and broke deserialize() calls.
- Low-level `MobileWalletAdapterClient` bridge=null path now throws a
  typed `SessionNotReadyException` with actionable remediation text.
- Every compat `AuthorizationResult` and nested `AuthorizedAccount` /
  `SignInResult` type carries full structural equality and hashing
  covering every MWA 2.0 field. Legacy flat `publicKey` / `accountLabel`
  fields marked `@Deprecated`.
- `TransactionBatchResult` + `TransactionItemResult` with init-time
  invariants: `results.size == input.size`, `results[i].index == i`,
  `success XOR error`.
- Scenario ownership inverted. Keypair, transport, and client all flow
  through `SessionEngine` / `SecureTransport` / constructor injection.
  `MwaAssociationKeys` moved behind `SessionEngine` and unreachable from
  Scenario.

### Fixed

- RN package version (`2.3.0`) aligned with Android dependency version.
- Podspec renamed to `ArtemisSolanaSDK`, iOS marketed as utility layer.
- `ArtemisModule.kt` duplicated / malformed `SolanaPayUri.Request` block
  removed; file structure cleaned and sorted.
- Readiness state on non-Android platforms returns
  `WalletReadyState.Unsupported` instead of always-`Installed`.
- Every em-dash purged from repo source and docs; "v0-project",
  "LunaSDK", and stale versions scrubbed.

## Unreleased

Production hardening pass. Closes the remaining reliability gaps from the v68 stack: explicit websocket state machine, DAS failover, standalone ATA handling, and a single framework event surface across every subsystem.

### Added

#### `ConnectionState` and observable transport state (`artemis-ws`)

Five-state sealed class at [foundation/artemis-ws/src/commonMain/kotlin/com/selenus/artemis/ws/ConnectionState.kt](foundation/artemis-ws/src/commonMain/kotlin/com/selenus/artemis/ws/ConnectionState.kt): `Idle`, `Connecting`, `Connected`, `Reconnecting`, `Closed`. Every state carries a monotonic `epoch` so observers can tell a fresh connect from a reconnect that landed back on `Connected`.

`RealtimeEngine` now exposes `state: StateFlow<ConnectionState>` and emits transitions on `connect()`, `reconnect()`, `close()`, and from the underlying transport events.

```kotlin
artemis.realtime.state
    .onEach { state ->
        when (state) {
            is ConnectionState.Connected     -> hideOfflineBanner()
            is ConnectionState.Reconnecting  -> showBanner("reconnecting")
            is ConnectionState.Closed        -> showBanner("offline")
            else -> Unit
        }
    }
    .launchIn(scope)
```

#### `RpcFallbackDas` and `CompositeDas` (`artemis-cnft`)

DAS resilience layer for production apps that cannot tolerate Helius downtime.

`RpcFallbackDas` at [ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/RpcFallbackDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/RpcFallbackDas.kt) synthesizes the same `DigitalAsset` view from vanilla RPC: `getTokenAccountsByOwner` filtered to NFT semantics (amount == 1, decimals == 0), Metaplex metadata PDA derivation, `getAccountInfo`, and Borsh-decoded metadata.

`CompositeDas` at [ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/CompositeDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/CompositeDas.kt) routes every query to the primary first, falls back on failure, and applies a 30-second cooldown so a burst of calls does not pay the primary timeout repeatedly. Emits `ArtemisEvent.Das.ProviderFailover` for telemetry.

```kotlin
val das: ArtemisDas = CompositeDas(
    primary  = HeliusDas(rpcUrl = "https://mainnet.helius-rpc.com/?api-key=$KEY"),
    fallback = RpcFallbackDas(rpc)
)
```

#### `AtaEnsurer` standalone utility (`artemis-cnft`)

Idempotent associated token account resolution and creation at [ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/AtaEnsurer.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/AtaEnsurer.kt).

`resolve()` returns the destination ATA address plus a create instruction when the account does not exist on-chain. `resolveBatch()` does N targets in a single `getMultipleAccounts` call. Positive and negative caches keep a 10-second TTL so back-to-back transfers do not re-query. Token-2022 is supported via the `tokenProgram` parameter.

```kotlin
val ensurer = AtaEnsurer(rpc)
val resolution = ensurer.resolve(payer = wallet.publicKey, owner = recipient, mint = usdcMint)

val instructions = buildList {
    resolution.createIx?.let(::add)
    add(tokenTransfer(source, resolution.ata, amount))
}
```

`MarketplacePreflight.validateNftTransfer` now accepts an optional `recipient` parameter and returns `prependIxs` containing the ATA create instruction when needed.

#### `ArtemisEvent` framework event bus (`artemis-core`)

Single `Flow<ArtemisEvent>` for every subsystem at [foundation/artemis-core/src/commonMain/kotlin/com/selenus/artemis/core/ArtemisEvent.kt](foundation/artemis-core/src/commonMain/kotlin/com/selenus/artemis/core/ArtemisEvent.kt).

Sealed class hierarchy: `Wallet.Connected / Disconnected / SessionExpired / AccountChanged`, `Tx.Sent / Confirmed / Failed / Retrying`, `Realtime.StateChanged / AccountUpdated / SignatureObserved`, `Das.ProviderFailover`, plus `Custom` for app-defined events. Every event carries `timestamp` and a stable `Source` enum.

`ArtemisEventBus` exposes filtered streams: `wallet()`, `tx()`, `realtime()`, `das()`, `bySource(source)`. Drop-oldest semantics so the bus never backpressures emitters.

`WalletSessionManager`, `RealtimeEngine`, `TxEngine` (via `TxPipeline`), and `CompositeDas` are wired into the bus automatically. Apps observe one stream:

```kotlin
ArtemisEventBus.events
    .onEach { event ->
        when (event) {
            is ArtemisEvent.Wallet.Connected      -> analytics.track("wallet_connected", event.publicKey)
            is ArtemisEvent.Tx.Confirmed          -> refreshBalances()
            is ArtemisEvent.Realtime.StateChanged -> banner.update(event.stateName)
            is ArtemisEvent.Das.ProviderFailover  -> log.warn(event.reason)
            else -> Unit
        }
    }
    .launchIn(scope)
```

### Changed

- `WalletSessionManager` constructor now takes optional `publishToBus` and `walletName` parameters. Default is `publishToBus = true`. Existing callers compile unchanged.
- `RealtimeEngine` constructor now takes optional `publishToBus` parameter (default `true`). Existing callers compile unchanged.
- `MarketplacePreflight.validateNftTransfer` signature extended with optional `recipient`, `payer`, and `tokenProgram` parameters. The old single-argument call site continues to work.
- `MarketplacePreflight.PreflightResult` now includes `prependIxs: List<Instruction>` (default empty).
- `artemis-cnft` `commonMain` now depends on `:artemis-programs` and `:artemis-nft-compat` for ATA derivation and metadata parsing.

### Tests

- New `ConnectionStateTest` at [foundation/artemis-ws/src/jvmTest/kotlin/com/selenus/artemis/ws/ConnectionStateTest.kt](foundation/artemis-ws/src/jvmTest/kotlin/com/selenus/artemis/ws/ConnectionStateTest.kt) covers state transitions and epoch ordering.
- New `ArtemisEventBusTest` at [foundation/artemis-core/src/jvmTest/kotlin/com/selenus/artemis/core/ArtemisEventBusTest.kt](foundation/artemis-core/src/jvmTest/kotlin/com/selenus/artemis/core/ArtemisEventBusTest.kt) covers subsystem stream filtering and emission ordering.

### Verification

Affected modules compile clean and all jvmTest suites pass: `artemis-core`, `artemis-ws`, `artemis-vtx`, `artemis-wallet`, `artemis-cnft`. Downstream modules (`artemis-metaplex`, `artemis-jupiter`, `artemis-actions`, `artemis-anchor`, `artemis-solana-pay`, `artemis-token2022`, `artemis-candy-machine`, `artemis-mplcore`) are binary-compatible and compile unchanged.

---

## 2.2.0 - April 14, 2026

Adds real-time subscriptions, Digital Asset Standard (DAS) queries, and marketplace primitives directly to the core mobile stack.

### New: RealtimeEngine (artemis-ws)

High-level account and signature subscription manager built on `SolanaWsClient`. Delivers typed `AccountNotification` callbacks without raw WebSocket bookkeeping.

```kotlin
val realtime = RealtimeEngine(endpoints = listOf("wss://atlas-mainnet.helius-rpc.com/?api-key=KEY"))
realtime.connect()

val handle = realtime.subscribeAccount(pubkey) { info ->
    println("lamports: ${info.lamports}, slot: ${info.slot}")
}

realtime.subscribeSignature(signature) { confirmed ->
    println("confirmed: $confirmed")
}
```

- `subscribeAccount(pubkey, commitment, callback)` returns `SubscriptionHandle`
- `subscribeSignature(sig, commitment, callback)` auto-removes on first notification
- `subscribeProgram(programId, commitment)` delegates to raw `SolanaWsClient`
- `close()` shuts down the WebSocket and clears all callbacks

### New: ArtemisDas + HeliusDas (artemis-cnft)

Typed DAS (Digital Asset Standard) interface for NFT/cNFT asset queries.

```kotlin
val das = HeliusDas("https://mainnet.helius-rpc.com/?api-key=KEY")

val nfts: List<DigitalAsset> = das.assetsByOwner(walletPubkey)
val asset: DigitalAsset? = das.asset("GdR7assetId...")
val collection: List<DigitalAsset> = das.assetsByCollection("CollMint...")
```

`DigitalAsset` carries: `id`, `name`, `symbol`, `uri`, `owner`, `royaltyBasisPoints`, `isCompressed`, `frozen`, `collectionAddress`, `collectionVerified`.

### New: MarketplaceEngine (artemis-cnft)

High-level NFT transfer and protocol execution engine.

```kotlin
val marketplace = MarketplaceEngine(rpc, txEngine, das)

// Fetch assets via DAS
val assets = marketplace.getAssetsByOwner(walletPubkey)

// Transfer a compressed NFT via Bubblegum
val result = marketplace.transferCnft(
    wallet     = walletAdapter,
    dasClient  = dasClient,
    assetId    = "GdR7...",
    merkleTree = Pubkey.fromBase58("tree..."),
    newOwner   = recipientPubkey
)

// Execute arbitrary protocol instructions (Tensor, etc.)
val result = marketplace.executeInstructions(wallet, instructions)
```

### Updated: ArtemisMobile (artemis-wallet-mwa-android)

`ArtemisMobile.create()` now wires the full v68 stack in one call.

```kotlin
val artemis = ArtemisMobile.create(
    activity     = this,
    identityUri  = Uri.parse("https://myapp.com"),
    iconPath     = "https://myapp.com/favicon.ico",
    identityName = "MyApp",
    rpcUrl       = "https://mainnet.helius-rpc.com/?api-key=KEY",
    wsUrl        = "wss://atlas-mainnet.helius-rpc.com/?api-key=KEY",
    dasUrl       = "https://mainnet.helius-rpc.com/?api-key=KEY"
)

// rpc, wallet, txEngine, session, realtime, das, marketplace all ready
artemis.realtime.connect()
val nfts = artemis.das?.assetsByOwner(artemis.session.publicKey)
```

### Build changes

- `artemis-cnft`: added `:artemis-wallet` to `commonMain` dependencies
- `artemis-wallet-mwa-android`: added `:artemis-ws` and `:artemis-cnft` dependencies

---

## 2.1.1 - April 3, 2026

**Major Release**: Kotlin Multiplatform (KMP) conversion across Foundation, Mobile, and Ecosystem rings.

### Kotlin Multiplatform

- **Ring 1 Foundation**: All 9 modules converted to KMP (`kotlin("multiplatform")` with `jvm()` target):
  `artemis-core`, `artemis-rpc`, `artemis-ws`, `artemis-tx`, `artemis-vtx`, `artemis-programs`, `artemis-errors`, `artemis-logging`, `artemis-compute`
- **Ring 2 Mobile**: `artemis-wallet` converted to KMP; `artemis-wallet-mwa-android` and `artemis-seed-vault` remain Android-only as intended
- **Ring 3 Ecosystem**: All 12 protocol modules converted to KMP:
  `artemis-discriminators`, `artemis-nft-compat`, `artemis-token2022`, `artemis-mplcore`, `artemis-anchor`, `artemis-solana-pay`, `artemis-candy-machine`, `artemis-candy-machine-presets`, `artemis-cnft`, `artemis-jupiter`, `artemis-actions`, `artemis-metaplex`

### Breaking Changes

- `JupiterClient` amount methods now use `Double` instead of `java.math.BigDecimal`
- `JupiterClient` / `ActionsClient` constructors accept `HttpApiClient` instead of `OkHttpClient`
- `SolanaPayUri.Request.amount` is now `String?` instead of `BigDecimal?`
- `BorshReader` (metaplex) constructor takes `ByteArray` instead of `ByteBuffer`

### Platform Abstraction

- `expect/actual` seams for SHA-256, Base64, Ed25519, secure random, system time
- `HttpApiClient` interface for HTTP transport (OkHttp actual on JVM)
- `HttpTransport` interface for RPC transport
- Zero `java.*` imports in any `commonMain` source set
- JVM toolchain set to 17 for all KMP and JVM modules

### Architecture

- Ring dependency enforcement via `./gradlew checkDependencyRings`
- Six-ring model: Foundation, Mobile, Ecosystem, Advanced, Compat, Interop
- Strict downward-only dependencies enforced at build time

## 1.6.0 - January 24, 2026

**Major Release**: Five new developer experience modules.

### New Modules

#### Transaction Intent Protocol (`artemis-intent`)
**Human-readable transaction decoding**

Decode raw Solana transactions into human-readable intent summaries with risk analysis:

```kotlin
import com.selenus.artemis.intent.TransactionIntentDecoder
import com.selenus.artemis.intent.TransactionIntent

val decoder = TransactionIntentDecoder()
val analysis = decoder.analyze(transaction)

// Get human-readable summary
println(analysis.summary)  // "Transfer 5 SOL to Abc123..., then swap 10 USDC"

// Check risk level
if (analysis.riskLevel == RiskLevel.HIGH) {
    showWarning("This transaction requires careful review")
}

// Get individual intents
analysis.intents.forEach { intent ->
    println("${intent.action}: ${intent.humanReadable}")
    println("Risk: ${intent.riskLevel}, Confidence: ${intent.confidence}")
}
```

**Supported Programs**:
- System Program (transfers, account creation)
- SPL Token & Token-2022 (transfers, approvals, minting)
- Associated Token Program (ATA creation)
- Compute Budget (priority fees, unit limits)
- Memo Program
- Stake Program (delegation, withdrawal)

#### Real-Time Portfolio Sync (`artemis-portfolio`)
**Live WebSocket portfolio tracking**

Reactive portfolio tracking with debounced updates and price feeds:

```kotlin
import com.selenus.artemis.portfolio.PortfolioTracker
import com.selenus.artemis.portfolio.PortfolioConfig

val tracker = PortfolioTracker(rpcApi, webSocketClient)

// Start tracking
tracker.trackWallet(myWallet)

// Reactive state updates
tracker.state.collect { portfolio ->
    println("Total: ${portfolio.totalValueUsd} USD")
    portfolio.assets.forEach { asset ->
        println("${asset.symbol}: ${asset.amount} (${asset.valueUsd} USD)")
    }
}

// Or collect events for UI updates
tracker.events.collect { event ->
    when (event) {
        is PortfolioEvent.AssetUpdated -> updateAssetCard(event.asset)
        is PortfolioEvent.PriceChanged -> animatePriceChange(event)
        is PortfolioEvent.TransactionDetected -> showNotification(event.signature)
    }
}
```

#### Offline Transaction Queue (`artemis-offline`)
**Durable offline transaction support**

Queue transactions while offline with automatic retry and durable nonces:

```kotlin
import com.selenus.artemis.offline.OfflineTransactionQueue
import com.selenus.artemis.offline.QueueConfig

val queue = OfflineTransactionQueue(
    submitter = DefaultTransactionSubmitter(rpcApi),
    storage = InMemoryQueueStorage(), // Or implement persistent storage
    config = QueueConfig(
        maxRetries = 5,
        retryDelayMs = 1000,
        useDurableNonce = true  // Transactions survive blockhash expiry
    )
)

// Queue while offline
val id = queue.enqueue(transaction, priority = Priority.HIGH)

// Later, when online
queue.processQueue()

// Track status
queue.events.collect { event ->
    when (event) {
        is QueueEvent.TransactionSubmitted -> println("Sent: ${event.signature}")
        is QueueEvent.TransactionConfirmed -> println("Confirmed: ${event.signature}")
        is QueueEvent.TransactionFailed -> handleFailure(event.error)
    }
}
```

#### Predictive Transaction Scheduler (`artemis-scheduler`)
**Network-aware transaction scheduling**

Predict optimal transaction submission times based on network conditions:

```kotlin
import com.selenus.artemis.scheduler.TransactionScheduler
import com.selenus.artemis.scheduler.SchedulerConfig

val scheduler = TransactionScheduler(rpcApi, SchedulerConfig())

// Get current network state
val networkState = scheduler.getNetworkState()
println("TPS: ${networkState.tps}, Congestion: ${networkState.congestionLevel}")

// Get scheduling recommendation
val recommendation = scheduler.recommend()
when (recommendation.action) {
    ScheduleAction.SUBMIT_NOW -> submitTransaction()
    ScheduleAction.WAIT -> {
        println("Wait ${recommendation.delayMs}ms for better conditions")
        println("Reason: ${recommendation.reason}")
    }
    ScheduleAction.INCREASE_PRIORITY -> {
        transaction.addPriorityFee(recommendation.suggestedPriorityFee)
        submitTransaction()
    }
}

// Monitor network conditions
scheduler.networkState.collect { state ->
    updateNetworkIndicator(state.congestionLevel)
}
```

#### Intelligent Batching Engine (`artemis-batch`)
**Automatic transaction batching**

Automatically combine multiple operations into optimized transactions:

```kotlin
import com.selenus.artemis.batch.TransactionBatchEngine
import com.selenus.artemis.batch.BatchOperation
import com.selenus.artemis.batch.BatchStrategy

val engine = TransactionBatchEngine(BatchConfig())

// Define operations
val operations = listOf(
    BatchOperation.Transfer(from, to1, 1_000_000),
    BatchOperation.Transfer(from, to2, 2_000_000),
    BatchOperation.TokenTransfer(tokenMint, from, to3, 100),
    BatchOperation.CreateAta(owner, tokenMint),
    BatchOperation.Memo("Batch payment")
)

// Plan the batch
val plan = engine.plan(operations, BatchStrategy.MINIMIZE_TRANSACTIONS)

println("${plan.operations.size} ops → ${plan.batches.size} transactions")
println("Estimated savings: ${plan.estimatedSavingsLamports} lamports")

// Build transactions
val transactions = engine.buildTransactions(plan, feePayer, recentBlockhash)

// Execute with progress tracking
engine.events.collect { event ->
    when (event) {
        is BatchEvent.BatchStarted -> showProgress(event.batchIndex, plan.batches.size)
        is BatchEvent.BatchCompleted -> updateProgress(event.result)
        is BatchEvent.AllCompleted -> showSuccess()
    }
}
engine.execute(plan) { tx, index -> submitTransaction(tx) }
```

### New Modules

| Module | Description | Dependencies |
|--------|-------------|--------------|
| `artemis-intent` | Transaction Intent Protocol | core, tx, programs |
| `artemis-portfolio` | Real-Time Portfolio Sync | core, rpc, ws |
| `artemis-offline` | Offline Transaction Queue | core, tx, rpc |
| `artemis-scheduler` | Predictive Transaction Scheduler | core, rpc |
| `artemis-batch` | Intelligent Batching Engine | core, tx, rpc, programs, compute |

### Why these modules matter

These modules address common developer pain points:

1. **Transaction Intent Protocol** - Users can finally understand what they're signing
2. **Real-Time Portfolio Sync** - No more manual polling, reactive UI updates
3. **Offline Transaction Queue** - Mobile apps work in subways, planes, dead zones
4. **Predictive Scheduler** - Lower costs, higher success rates during congestion
5. **Intelligent Batching** - Fewer transactions, lower fees, better UX

### Correct Import Paths

```kotlin
// Transaction Intent Protocol
import com.selenus.artemis.intent.TransactionIntentDecoder
import com.selenus.artemis.intent.TransactionIntent
import com.selenus.artemis.intent.RiskLevel

// Real-Time Portfolio
import com.selenus.artemis.portfolio.PortfolioTracker
import com.selenus.artemis.portfolio.Asset
import com.selenus.artemis.portfolio.PortfolioEvent

// Offline Queue
import com.selenus.artemis.offline.OfflineTransactionQueue
import com.selenus.artemis.offline.QueuedTransaction
import com.selenus.artemis.offline.TransactionStatus

// Predictive Scheduler
import com.selenus.artemis.scheduler.TransactionScheduler
import com.selenus.artemis.scheduler.NetworkState
import com.selenus.artemis.scheduler.ScheduleAction

// Intelligent Batching
import com.selenus.artemis.batch.TransactionBatchEngine
import com.selenus.artemis.batch.BatchOperation
import com.selenus.artemis.batch.BatchPlan
```

---

## 1.5.1 - January 24, 2026

**Patch Release**: API Fixes & Documentation Improvements

This patch addresses API issues reported by integrators and improves documentation accuracy.

### Fixes

#### Token-2022 Module (`artemis-token2022`)
- **Added** `Token2022Tlv` in correct package `com.selenus.artemis.token2022`
  - TLV decoding utilities for all 19 Token-2022 extension types
  - `decode()`, `findByType()`, `hasExtension()`, `getTypeName()` methods

#### Compute Budget Module (`artemis-compute`)
- **Added** `ComputeBudgetPresets` to `artemis-compute` module (was only in `artemis-gaming`)
  - Tier enum: `STANDARD`, `ENHANCED`, `PRIORITY`, `URGENT`, `MAXIMUM`
  - `preset(tier)`, `setComputeUnitLimit(units)`, `setComputeUnitPrice(microLamports)`
  - `custom(units, microLamports)` for advanced use cases

#### DePIN Module (`artemis-depin`)
- **Added** `DeviceAttestation` for device attestation proofs
  - `createAttestation()`, `createChallenge()`, `respondToChallenge()`, `verifyAttestation()`
  - `AttestationProof` and `AttestationChallenge` data classes
- **Clarified** `LocationProof` is a data class inside `DeviceIdentity.kt`

#### RPC Module (`artemis-rpc`)
- **Added** `AccountInfo` typed wrapper with `.owner`, `.lamports`, `.data` properties
- **Added** `TokenAccountInfo` for parsed SPL token accounts
- **Added** `MintInfo` for parsed mint accounts
- **Added** `getAccountInfoParsed()`, `getTokenAccountInfoParsed()`, `getMintInfoParsed()` methods to `RpcApi`

### Documentation

- **Updated** README.md with a full API reference section
  - Correct import paths for all modules
  - Code samples for Token-2022, Compute, Gaming, Privacy, DePIN
- **Updated** Migration Guide with accurate package names
- **Added** Troubleshooting section for common import issues
- **Clarified** class naming: `VerifiableRandomness` (not `VrfUtils`)

### Correct Import Paths (Quick Reference)

```kotlin
// Core
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Keypair

// RPC with typed responses
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.AccountInfo

// Token-2022
import com.selenus.artemis.token2022.Token2022Tlv

// Compute
import com.selenus.artemis.compute.ComputeBudgetPresets

// Gaming (note: VerifiableRandomness, not VrfUtils)
import com.selenus.artemis.gaming.VerifiableRandomness
import com.selenus.artemis.gaming.PriorityFeeOracle
import com.selenus.artemis.gaming.RewardDistribution

// Privacy
import com.selenus.artemis.privacy.ConfidentialTransfer

// DePIN
import com.selenus.artemis.depin.DeviceAttestation
import com.selenus.artemis.depin.DeviceIdentity  // Contains LocationProof
```

---

## 1.5.0 - January 24, 2026

 **Major Release**: Privacy and gaming modules.

New privacy and gaming features following Solana Foundation standards and modern Android architecture patterns.

### New Features

#### Privacy Module (`artemis-privacy`)
Cryptographically-sound privacy features for confidential transactions and anonymous operations:

- **Confidential Transfers** (`ConfidentialTransfer.kt`)
  - Pedersen commitments for hidden transaction amounts
  - Range proofs to prevent overflow attacks
  - AES-256-GCM encrypted amounts with SecureCrypto
  - Auditor key support for regulatory compliance
  - Mobile-optimized cryptographic operations

- **Ring Signatures** (`RingSignature.kt`)
  - SAG (Spontaneous Anonymous Group) signatures
  - Key images for double-spend prevention
  - Linkable signatures for vote tracking
  - Anonymous DAO voting, whistleblower protection
  - Up to 128 members per ring

- **Mixing Pools** (`MixingPool.kt`)
  - CoinJoin-style transaction mixing
  - Commit-reveal scheme for output privacy
  - Shuffled outputs to break transaction graph
  - Configurable pool sizes (3-10 participants)

#### Gaming Module Enhancements (`artemis-gaming`)
Production-ready gaming utilities with cryptographic guarantees:

- **Verifiable Randomness** (`VerifiableRandomness.kt`)
  - VRF (Verifiable Random Function) with proofs
  - Commit-reveal scheme for player-contributed entropy
  - Multi-party random beacon support
  - Provably fair for card games, loot boxes, matchmaking
  - Mobile-optimized (no heavy curve operations)

- **Game State Proofs** (`GameStateProofs.kt`)
  - Merkle-ized game state for efficient verification
  - State transition proofs (valid move verification)
  - Optimistic state channels with fraud proofs
  - Checkpoint system for state recovery
  - Off-chain gaming with on-chain dispute resolution

- **Reward Distribution** (`RewardDistribution.kt`)
  - 4 payout strategies:
    - Winner Takes All
    - Linear Decay
    - Exponential Payout (configurable decay)
    - Poker-style (50%/30%/20% splits)
  - Merkle claim trees for gas-efficient payouts
  - Streamed rewards support
  - Battle royale, tournaments, esports ready

#### Metaplex Module Enhancements (`artemis-metaplex`)

- **Advanced NFT Operations** (`AdvancedNftOperations.kt`)
  - Batch minting (up to 4 NFTs per transaction)
  - Dynamic metadata with state hashing
  - Collection management with verification
  - Royalty enforcement helpers
  - Off-chain metadata caching
  - Mobile-first design patterns

#### Token-2022 Module Enhancements (`artemis-token2022`)

- **Advanced Token-2022 Extensions** (`AdvancedToken2022Extensions.kt`)
  - Complete extension support:
    - Interest-Bearing Tokens (automatic yield calculation)
    - Non-Transferable/Soulbound Tokens
    - Permanent Delegate
    - Transfer Hooks (custom logic)
    - Metadata Pointer (on-chain metadata)
    - Confidential Transfers (private amounts)
    - CPI Guard
    - Default Account State
  - `prepareMintWithExtensions()` for multi-extension mints
  - Mobile-optimized serialization

#### Wallet Module Enhancements (`artemis-wallet`)

- **SendTransactionOptions API**
  - Full commitment level control (processed/confirmed/finalized)
  - Preflight configuration (skip/enable, commitment)
  - Max retries configuration
  - Batch transaction support with ordered execution
  - `waitForCommitmentToSendNextTransaction` for dependent transactions
  - Priority fee strategy integration
  - Mobile-optimized defaults

- **MWA Adapter Updates** (`artemis-wallet-mwa-android`)
  - Implements new `WalletAdapterSignAndSend` interface
  - `signAndSendTransaction()` with `SendTransactionOptions`
  - `signAndSendTransactions()` with `BatchSendResult`
  - Full Solana Mobile Wallet Adapter 2.0 parity

### 🔄 Changed

- **Transaction Infrastructure**: Enhanced with `SendTransactionOptions` across all wallet adapters
- **Mobile Wallet Adapter**: Updated to support structured transaction results with commitment tracking
- **API Consistency**: All wallet methods now follow coroutine-first patterns with Flow

### Architecture

- **Solana Foundation Standards**: cryptographic implementations verified against official specifications
- **Modern Android architecture**: Kotlin Coroutines, Flow, StateFlow
- **Solana Mobile compatibility**: source-compatible client-library migration path for Solana Mobile apps
- **BIP-39 / SLIP-0010 verified**: cryptographic primitives match `bitcoin/bips` and `satoshilabs/slips`
- **Zero new dependencies**: built on existing BouncyCastle and the in-repo SecureCrypto module
- **Mobile-first**: tuned for Android performance and battery use

### Verification

- **Full project build**: 297 Gradle tasks pass on a clean checkout
- **Zero compilation errors** across 28+ modules at the time of release
- **Cryptographic verification**:
  - BIP-39: PBKDF2-HMAC-SHA512 with 2048 iterations
  - SLIP-0010: Ed25519 derivation with the `ed25519 seed` constant
  - All implementations match official specifications

### Release docs

- Main README updated with feature descriptions
- Module-specific documentation added for new features
- Devnet integration test sample added
- Migration guides updated for Solana Mobile SDK users

### Targeted use cases

- Mobile games (VRF, state proofs, reward distribution)
- Privacy-focused dApps (confidential transfers, ring signatures)
- NFT marketplaces (batch minting, dynamic metadata)
- DeFi protocols (Token-2022 extensions, interest-bearing tokens)

---

## 1.4.0

**Breaking Change**: Renamed `artemis-runtime` to `artemis-core` to match Solana Mobile SDK naming convention.

### Changed

- **Module Rename**: `artemis-runtime` → `artemis-core`
  - Matches Solana Mobile's `web3-core` naming convention for source compatibility
  - Also absorbed former `artemis-core` (multiplatform) utilities
  - `artemis-core` is now the single foundational module containing:
    - Primitives: Pubkey, Keypair, Base58, Pda, Crypto, Signer
    - Utilities: BatchProcessor, Flows, StateManagement, TransactionPipeline

### Migration

Replace `artemis-runtime` dependency with `artemis-core`:
```kotlin
// Before
implementation("xyz.selenus:artemis-runtime:1.3.x")

// After  
implementation("xyz.selenus:artemis-core:1.4.0")
```

Import paths remain the same (`com.selenus.artemis.core.*`).

### Removed

- `artemis-runtime` module (renamed to `artemis-core`)
- `artemis-core-jvm` multiplatform artifact (no longer needed)

## 1.3.1

Patch release fixing Maven Central publishing for multiplatform modules.

### Fixed

- Added Dokka javadoc generation for `artemis-core-jvm` multiplatform artifact
- Fixed Maven Central validation requirement for javadoc JAR in JVM publications

## 1.3.0

Major release. Unit tests across all modules plus documentation updates.

### Added

- **Test Coverage**: Added unit tests for all 26+ modules
  - artemis-candy-machine, artemis-candy-machine-presets
  - artemis-cnft, artemis-compute, artemis-core
  - artemis-depin, artemis-discriminators, artemis-errors
  - artemis-gaming, artemis-logging, artemis-metaplex
  - artemis-mplcore, artemis-nft-compat, artemis-presets
  - artemis-preview, artemis-privacy, artemis-programs
  - artemis-replay, artemis-rpc, artemis-runtime
  - artemis-seed-vault, artemis-solana-pay, artemis-token2022
  - artemis-tx, artemis-tx-presets, artemis-vtx
  - artemis-wallet, artemis-ws

### Fixed

- Fixed invalid Candy Guard program ID in `CandyMachineIds.kt`
- Fixed PDA seed length validation in MPL Core tests

### Documentation

- Updated README with complete module listing (26+ modules)
- Reorganized module documentation by category (Core, Transactions, NFT, Mobile, Gaming)
- Updated all version references to 1.3.0

## 1.2.0

Initial Maven Central release with full SDK feature set.

## 1.0.8

Patch release focusing on code hygiene and legacy cleanup.

### Changes
- **Refactor**: Defined Artemis-native `SeedVaultConstants` with full documentation.
- **Cleanup**: Removed legacy `com.solana` packages and duplicate `SignInWithSolana` logic from MWA module.
- **Verification**: Validated MWA and Seed Vault implementations are self-contained.

## 65

Hardening + Metaplex parity pass.

### Changes

- Added `@ExperimentalArtemisApi` annotation for clarifying stability boundaries.
- Added `:artemis-metaplex` one-stop `Metaplex` facade that composes supported Metaplex program workflows:
  - Token Metadata reads via `:artemis-nft-compat`
  - Candy Machine v3 mint presets via `:artemis-candy-machine-presets`
  - Bubblegum/cNFT flows via `:artemis-cnft`
- Added `docs/metaplex-parity.md` checklist.

- Added Metaplex-style NFT query helpers to `:artemis-nft-compat` (indexer-free):
  - `NftClient.findByMint`
  - `NftClient.findAllByMintList`
  - `NftClient.findAllByOwner` (heuristic: token accounts amount == 1)
  - `NftClient.findAllByCreator` (memcmp filter on metadata creator slots; may be heavy)
  - `NftClient.findAllByCandyMachineV2` (best-effort creator-slot filter)

These mirror the common Metaplex Android SDK “find” methods but keep Artemis indexer-free.

### Non-goals

- Auction House / Gumdrop are not included in default surface area. They can land as optional modules if/when needed.

## 64: Solana Mobile Compile-Proof Sample + CI Fix

### Changes

1. **CI now provisions Android SDK**
   - Adds `android-actions/setup-android@v3`
   - Installs `platforms;android-35` and `build-tools;35.0.0`

2. **Optional Android sample app** (`:samples:solana-mobile-compose-mint-app`)
   - Demonstrates:
     - `MwaWalletAdapter.connect()`
     - `CandyMachineMintPresets.mintNewWithSeed(...)`
   - Excluded from the default build unless enabled with:
     `-PenableAndroidSamples=true`

3. **CONTRIBUTING.md**
   - Defines build and review commands

### Tenets audit

- No new required dependencies in core modules
- Sample is optional and does not pollute Artemis core
- No TODOs or placeholders added

## 63

This release hardens Artemis for Solana Kit / Solana Mobile review by making builds reproducible from a fresh checkout.

### Added

- Gradle wrapper (`gradlew`, `gradlew.bat`, `gradle/wrapper/*`) so contributors and CI can build without a local Gradle install.
- GitHub Actions CI workflow that runs `./gradlew build` on push and pull requests.
- `scripts/verify.sh` for local verification.

### Notes

- The wrapper is intentionally lightweight and reads `gradle/wrapper/gradle-wrapper.properties` for the Gradle distribution URL.

## 62

Hardening pass for Solana Kit / Solana Mobile review readiness.

### Changes

- Docs: replaced stale package map with a module-accurate `docs/packages.md`.
- Docs: added `docs/public-api.md` to name the intended stable entrypoints.
- Docs: added `docs/why-artemis-vs-kotlin-sdks.md` for reviewer context.
- Samples: added `samples/solana-mobile-compose-mint` walkthrough for MWA + Candy Machine mint preset.

### No breaking changes

This release is documentation, clarity, and integration hardening. No runtime behavior changes.

## 60

### Added

- `artemis-candy-machine-presets`: optional one-call Candy Machine mint preset for mobile.
  - Uses v58 planner + safe builder to construct `mint_v2` deterministically.
  - Uses v59 transaction composer preset for optional ATA creation, priority fees, and resend/confirm.

### Docs

- Added: `docs/candy-machine-mint-presets.md`

## 59

Transaction composer presets.

### Added

- **artemis-tx-presets**: optional composer presets for mobile and games
  - create missing ATAs (only when needed)
  - priority fees and compute limits injected via `SendPipeline`
  - resend and confirm loop for flaky mobile networks

### Docs

- `docs/tx-composer-presets.md`

## 56 highlights

Metaplex parity upgrades (optional module)

pNFT:
- Token record PDA + tolerant token record parser
- NftClient helper to fetch token records for UX (locked state, delegates, rule sets)

Collections:
- Collection authority record PDA + parser + fetch helper
- Token Metadata instruction builders:
  - approveCollectionAuthority
  - revokeCollectionAuthority
  - setAndVerifyCollection
  - unverifyCollection
  - verifySizedCollectionItem

Metadata parser now also surfaces collectionDetails (sized collections).

## 55 highlights

Metaplex-compatible capabilities (optional module)

- Token Metadata PDAs (metadata, master edition, edition marker, token record, collection authority record)
- Metadata parser expanded (collection + uses)
- MasterEditionV2 parser
- Token Metadata instruction builders:
  - createMetadataAccountV3
  - createMasterEditionV3
  - updateMetadataAccountV2
  - signMetadata
  - verifyCollection
- RPC-only wallet NFT listing helper:
  - listWalletNfts(owner) derives metadata PDAs and uses getMultipleAccounts for batch fetch

## 54 highlights

1) Token program helpers
- SPL Token builders (transfer, mintTo, burn, closeAccount, transferChecked, syncNative, initializeMint2)
- Token-2022 builders (initializeMint2, transferChecked, mintToChecked, closeAccount)
- Associated Token Account create instruction builder (supports Token and Token-2022)

2) Optional Metaplex-compatible NFT module
- PDA derivations for metadata and master edition
- Metadata fetch + minimal Borsh parse for name/symbol/uri/sellerFee/creators

3) Solana Mobile migration doc
- Adopt Artemis native MWA client layer in 15 minutes

## 53 highlights

- Batch-aware MWA routing based on get_capabilities limits
- Per-batch retry helper for wallet operations
- Docs for batching behavior

## 52 highlights

- MWA feature detection via get_capabilities
- Automatic fallback routing between sign-and-send and sign-only
- Adapter helper `signThenSendViaRpc` that routes between sign-and-send and sign-only automatically

## 50 highlights

### Wallet and mobile app wiring

- Android MWA adapter adds optional sign-and-send fast path when wallet supports it
- DataStoreAuthTokenStore for authToken persistence
- Android sample includes a minimal Send SOL + Memo flow using Artemis transaction builder

Arcana and Arcane remain optional and do not affect core SDK usage.

## 49 highlights

- Android MWA wallet adapter module (reference implementation)
- Local signer wallet adapter for tests and server-side
- Wallet integration docs for Android and generic usage

## 48 highlights

Core SDK improvements focused on being a general-purpose Solana Kotlin SDK.

### RPC reliability and ergonomics

- JsonRpcClient now supports retry and backoff via RpcClientConfig
- RpcFacade groups RPC into smaller surfaces
- new docs: rpc-reliability.md and rpc-facade.md

### Game presets expansion

Arcane rollup presets now include CASINO and LOTTERY styles.
Arcane remains optional and separate from the core Solana replacement SDK.

## 47 highlights

- RPC "long tail" completion helpers and typed filter builders
- Confirmation utilities for mobile reliability
- Token and stake query helpers

### What shipped

- RpcFilters: memcmp and dataSize builders for getProgramAccounts
- RpcApi.confirmTransaction: signature status polling
- RpcApi.sendAndConfirmRawTransaction: one-call send + confirm
- additional wrappers for token, stake, fee, and slot/commitment methods
- callRaw remains available for any RPC not explicitly wrapped yet

This release reduces the need for `callRaw` in common apps while keeping full coverage.

## 46 highlights

- Stable error taxonomy for mobile UX (artemis-errors)
- RpcApi expanded toward full Solana JSON-RPC coverage
- RpcApi.callRaw added for any remaining methods not wrapped yet
- SendPipeline convenience overload uses default blockhash error detection

## 45 highlights

SolanaKT parity sweep for RPC.

### What shipped

- artemis-rpc rebuilt for correctness and maintainability
- expanded RPC method coverage used by mobile apps
- Ktor parity via HttpTransport remains supported
- compatibility map: docs/compat/solanakt.md
- request fixture unit tests for critical methods

### Next

- expand RPC methods used by token/NFT stacks (more filters, parsed variants)
- add mobile-friendly error taxonomy across RPC and wallet

## 44 highlights

- artemis-logging: optional SLF4J logging facade (reflection bridge) with stdout fallback
- artemis-rpc: pluggable HttpTransport for Ktor parity without extra dependencies
- audit checklist added (docs/audit.md)

This release improves mobile and app-stack compatibility while keeping Artemis modular.

## 43 highlights

Core SDK upgrade: Wallet capability layer and unified send pipeline facade.

### What shipped

- artemis-wallet:
  - WalletAdapter contract
  - WalletCapabilities + caching
  - request hints (sign, re-sign, fee payer swap)
  - SendPipeline facade with compute tuning and re-sign handling

### Why it matters

Android wallets differ in:
- signing formats
- batch support
- re-sign behavior
- fee payer swap and partial signing

This layer normalizes the differences so apps can drop in with fewer custom branches.

### Example

```kotlin
val result = SendPipeline.send(
  config = SendPipeline.Config(desiredPriority0to100 = 60),
  adapter = walletAdapter,
  getLatestBlockhash = { rpc.getLatestBlockhash() },
  compileLegacyMessage = { bh, computeIxs ->
    txCompiler.compileLegacy(blockhash = bh, computeIxs = computeIxs)
  },
  sendSigned = { signed -> rpc.sendRawTransaction(signed) },
  isBlockhashFailure = { err -> err.message?.contains("blockhash", ignoreCase = true) == true }
)
```

## 42 highlights

Core SDK upgrade: Compute budget helpers.

### What shipped

- artemis-compute: ComputeBudgetProgram builders and ComputeBudgetBuilder
- integration with TxBudgetAdvisor advice (v41)

### ComputeBudgetBuilder

Use game friendly presets or your own priority:

```kotlin
val instructions = ComputeBudgetBuilder()
  .forGameAction(ComputeBudgetBuilder.GamePriority.PLAYER_ACTION)
  .withLegacySizeBytes(advice.legacySizeBytes)
  .withV0SizeBytes(advice.v0SizeBytes)
  .buildInstructions()
```

Or build from the TxBudgetAdvisor output:

```kotlin
val instructions = ComputeBudgetBuilder()
  .fromAdvice(advice)
  .buildInstructions()
```

This reduces failed sends on mobile by keeping compute and fees consistent.

## 41 highlights

Core SDK upgrades focused on mobile reliability:

- wallet re-sign primitives (refresh + re-sign loop interfaces)
- transaction budget advisor (size and compute heuristics for v0 + ALTs)
- package map updated so modules stay easy to remember

### Wallet resilience

WalletResilience provides:
- WalletSigner interface
- SignerCapabilities
- withReSign() helper for blockhash refresh flows

This reduces "send failed" incidents on mobile when users background apps or approve slowly.

### TxBudgetAdvisor

TxBudgetAdvisor.advise() returns:
- legacy and v0 message size
- shouldPreferV0 decision
- recommended compute unit limit and price

Games can tune priority from 0..100 depending on user action value.

## 40 highlights

- zone rate policy helper for cost predictability
- package map to keep modules easy to remember

## 39 highlights

- websocket microblock stream can request delta-first payloads

MicroblockStreamClient.connect(, preferDelta = true, )

When preferDelta is true and the server has deltaB64:
- framesCjsonB64 is nulled
- deltaB64 is included

## 38 highlights

- preferDelta support for cheaper microblock fetches
- tuning client helper for Arcane Cloud recommendations
- retention guidance for studios that want low infra costs

### preferDelta

ArcaneMicroblockPager.fetch(, preferDelta = true)

This requests:
- preferDelta=true

Arcane Cloud will return:
- framesCjsonB64 = null
- deltaB64 filled when available

Decode:
- DeltaCodec.decodeDeltaB64Url(deltaB64)

### Retention

Arcane Cloud can delete old raw frames after microblocks exist.
Studios can keep a safety window for debugging and audits.

### Tuning

TuningClient.recommendations() returns JSON that includes:
- recommended ticks
- suggested retention window

## 37 highlights

- delta microblock decode support (gzip)
- genre preset helpers for cadence
- docs for cost and tuning

### Delta

Arcane Cloud may return deltaB64 on microblocks.

Decode:
- DeltaCodec.decodeDeltaB64Url(deltaB64)

This reduces egress and keeps Arcane Cloud costs comparable to other engines.

### Presets

GenrePresets provides recommended defaults for:
- shooters
- runners
- platformers
- RPG and MMORPG

## 36 highlights

### Arcane Cloud

- live microblock websocket stream pushes new microblocks as they are flushed
- microblock cadence is configurable for cost control

Environment:
- ARCANE_MICROBLOCK_RT_TICKS (default 30)
- ARCANE_MICROBLOCK_DUR_TICKS (default 60)

### Artemis SDK

- SessionMigration helper for rollover + gateway affinity
- Microblock stream client continues to work unchanged
- ReadModels expands with token, NFT, and program read model interfaces

This keeps the SDK neutral:
- raw RPC implementations work
- Luna (Helius) implementations work
- Arcane Cloud paid bundles work

## 35 highlights

- rollup microblock paging client
- rollup microblock stream client (websocket)
- memo helper for commit anchoring
- core read model interfaces (provider-agnostic)

### Rollup stream

MicroblockStreamClient connects to:
- /v1/rollup/microblocks/stream

It is newline-delimited json.

### Anchoring

RollupMemo.memosForCommit(commit) returns memo strings.
