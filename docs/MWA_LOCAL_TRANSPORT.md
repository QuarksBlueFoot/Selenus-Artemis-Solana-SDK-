# Local Mobile Wallet Adapter transport

The production local association path uses the roles defined by the [MWA specification](https://solana-mobile.github.io/mobile-wallet-adapter/spec/spec.html#local-uri). The dapp chooses a port in 49152–65535, launches the association URI, and connects to the wallet's loopback WebSocket listener at /solana-wallet. The historical server-accepting MwaSession overload remains available as a transport seam, not the normal dapp association path.

The dapp requests both MWA WebSocket subprotocols. The listener prefers binary and also supports Base64 text. Both roles use one native frame engine, including a bounded HTTP upgrade, canonical length and masking checks, fragmentation, server ping/pong handling, a 1 MiB wire-message cap, and a 16-message inbound queue. Queue exhaustion fails the connection instead of losing an encrypted frame. Base64 text uses the same wire cap, so its raw payload limit is lower.

The native request writer serializes encrypted frame emission and sequence assignment; at most 64 outstanding requests are admitted. The request deadline includes queueing, writing and the response. A cancellation or timeout closes the connection and resolves other pending requests. It cannot undo a transaction that a wallet has already submitted. A dapp must reconcile its signature before attempting another submission. A terminated transport is not reused.

The session protocol is independent of Solana transaction versions. A modern association advertises v=1 and v=legacy as repeated parameters. The historical public protocolVersionMajor=2 default remains an alias for the modern MWA RPC contract, not the literal URI token 2. Explicit 0 omits version negotiation. An exact legacy HELLO response without session properties can still be accepted; malformed appended encrypted properties cannot.

The signed HELLO and ephemeral ECDH remain the association boundary. Browser origins are not categorically rejected; the listener requires a loopback Host, bounded headers, valid upgrade and a supported subprotocol. This does not establish wallet identity by itself. The transport currently closes the socket on failure rather than completing a WebSocket close handshake.

## Qualification

The shared transport source was exercised independently on Kotlin/JVM with real loopback TCP sockets. Tests cover binary messages in both directions at length boundaries, a raw Base64 peer and upgrade/frame pipelining, delayed listener startup, invalid masking/RSV/control framing and interleaving, unsupported subprotocols and explicit queue failure. The module includes regression tests for the native request queue, typed errors and corrected dapp/wallet round trip.

Full Android compilation, device lifecycle testing, real external-wallet conformance and compatibility across MWA releases remain release gates. No complete MWA parity claim is made on the basis of the isolated transport checks.

## Transaction capabilities and submission outcomes

Solana V1 is live; wallets opt into V1 capability advertisement only after their signing backend supports that wire format. This is independent of the negotiated MWA session protocol. The native client converts canonical Base64 wallet transaction signatures to Base58 IDs for RPC and rejects wrong response counts. Modern negotiated sessions recognize mandatory sign-and-send when its legacy boolean is absent. The compatibility configuration rejects unknown transaction versions rather than advertising a different format.

Native wallet sends forward the requested commitment and batch sequencing policy. A successful wallet response to a requested commitment is wallet-reported confirmation; a custom RPC broadcaster that returns only a signature does not establish confirmation. Batch processing stops at the first failed or uncertain chunk. Valid partial IDs in NOT_SUBMITTED are retained as error-bearing results, not success. Callers must reconcile them before retrying. The wire-value helper passed 200,000 randomized padded/unpadded signature encoding round trips; full Android and external-wallet qualification remain pending.
