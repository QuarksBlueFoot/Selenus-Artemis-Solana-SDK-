"use strict";

const { defineArtemisProgram } = require("./programs-core.js");

// Core programs as data. build-solana-programs.cjs writes this file from the
// Codama IDLs the program repositories publish, at the commits it lists; edit
// that script, not this file. A client is compiled the first time it is asked
// for, so a program that is never used costs its definition and nothing more.

const definitions = {
    // solana-program/system at e9cb05138ea8
    system: () => ({
        name: "system",
        address: "11111111111111111111111111111111",
        instructions: {
            createAccount: {"optionalAccounts":"omitted","accounts":[{"name":"payer","signer":true,"writable":true,"default":{"payer":true}},{"name":"newAccount","signer":true,"writable":true}],"args":[{"name":"discriminator","type":"u32","value":0},{"name":"lamports","type":"u64"},{"name":"space","type":"u64"},{"name":"programAddress","type":"address"}],"discriminators":[{"field":"discriminator"}],"byteDeltas":[{"value":{"arg":"space"}}]},
            assign: {"optionalAccounts":"omitted","accounts":[{"name":"account","signer":true,"writable":true}],"args":[{"name":"discriminator","type":"u32","value":1},{"name":"programAddress","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            transferSol: {"optionalAccounts":"omitted","accounts":[{"name":"source","signer":true,"writable":true},{"name":"destination","writable":true}],"args":[{"name":"discriminator","type":"u32","value":2},{"name":"amount","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            createAccountWithSeed: {"optionalAccounts":"omitted","accounts":[{"name":"payer","signer":true,"writable":true,"default":{"payer":true}},{"name":"newAccount","writable":true},{"name":"baseAccount","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":3},{"name":"base","type":"address"},{"name":"seed","type":{"kind":"utf8","maxLength":4096,"prefix":"u64"}},{"name":"amount","type":"u64"},{"name":"space","type":"u64"},{"name":"programAddress","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            advanceNonceAccount: {"optionalAccounts":"omitted","accounts":[{"name":"nonceAccount","writable":true},{"name":"recentBlockhashesSysvar","default":{"address":"SysvarRecentB1ockHashes11111111111111111111"}},{"name":"nonceAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":4}],"discriminators":[{"field":"discriminator"}]},
            withdrawNonceAccount: {"optionalAccounts":"omitted","accounts":[{"name":"nonceAccount","writable":true},{"name":"recipientAccount","writable":true},{"name":"recentBlockhashesSysvar","default":{"address":"SysvarRecentB1ockHashes11111111111111111111"}},{"name":"rentSysvar","default":{"address":"SysvarRent111111111111111111111111111111111"}},{"name":"nonceAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":5},{"name":"withdrawAmount","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            initializeNonceAccount: {"optionalAccounts":"omitted","accounts":[{"name":"nonceAccount","writable":true},{"name":"recentBlockhashesSysvar","default":{"address":"SysvarRecentB1ockHashes11111111111111111111"}},{"name":"rentSysvar","default":{"address":"SysvarRent111111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u32","value":6},{"name":"nonceAuthority","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            authorizeNonceAccount: {"optionalAccounts":"omitted","accounts":[{"name":"nonceAccount","writable":true},{"name":"nonceAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":7},{"name":"newNonceAuthority","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            allocate: {"optionalAccounts":"omitted","accounts":[{"name":"newAccount","signer":true,"writable":true}],"args":[{"name":"discriminator","type":"u32","value":8},{"name":"space","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            allocateWithSeed: {"optionalAccounts":"omitted","accounts":[{"name":"newAccount","writable":true},{"name":"baseAccount","signer":true}],"args":[{"name":"discriminator","type":"u32","value":9},{"name":"base","type":"address"},{"name":"seed","type":{"kind":"utf8","maxLength":4096,"prefix":"u64"}},{"name":"space","type":"u64"},{"name":"programAddress","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            assignWithSeed: {"optionalAccounts":"omitted","accounts":[{"name":"account","writable":true},{"name":"baseAccount","signer":true}],"args":[{"name":"discriminator","type":"u32","value":10},{"name":"base","type":"address"},{"name":"seed","type":{"kind":"utf8","maxLength":4096,"prefix":"u64"}},{"name":"programAddress","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            transferSolWithSeed: {"optionalAccounts":"omitted","accounts":[{"name":"source","writable":true},{"name":"baseAccount","signer":true},{"name":"destination","writable":true}],"args":[{"name":"discriminator","type":"u32","value":11},{"name":"amount","type":"u64"},{"name":"fromSeed","type":{"kind":"utf8","maxLength":4096,"prefix":"u64"}},{"name":"fromOwner","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            upgradeNonceAccount: {"optionalAccounts":"omitted","accounts":[{"name":"nonceAccount","writable":true}],"args":[{"name":"discriminator","type":"u32","value":12}],"discriminators":[{"field":"discriminator"}]},
            createAccountAllowPrefund: {"optionalAccounts":"omitted","accounts":[{"name":"newAccount","signer":true,"writable":true},{"name":"payer","signer":true,"writable":true,"optional":true,"default":{"payer":true}}],"args":[{"name":"discriminator","type":"u32","value":13},{"name":"lamports","type":"u64","default":{"value":0}},{"name":"space","type":"u64"},{"name":"programAddress","type":"address"}],"discriminators":[{"field":"discriminator"}],"byteDeltas":[{"value":{"arg":"space"}}]}
        },
        accounts: {
            nonce: {"type":{"kind":"struct","fields":[["version",{"kind":"enum","variants":["legacy","current"],"tag":"u32"}],["state",{"kind":"enum","variants":["uninitialized","initialized"],"tag":"u32"}],["authority","address"],["blockhash","address"],["lamportsPerSignature","u64"]]},"size":80}
        },
        errors: {
            accountAlreadyInUse: {"code":0,"message":"an account with the same address already exists"},
            resultWithNegativeLamports: {"code":1,"message":"account does not have enough SOL to perform the operation"},
            invalidProgramId: {"code":2,"message":"cannot assign account to this program id"},
            invalidAccountDataLength: {"code":3,"message":"cannot allocate account data of this length"},
            maxSeedLengthExceeded: {"code":4,"message":"length of requested seed is too long"},
            addressWithSeedMismatch: {"code":5,"message":"provided address does not match addressed derived from seed"},
            nonceNoRecentBlockhashes: {"code":6,"message":"advancing stored nonce requires a populated RecentBlockhashes sysvar"},
            nonceBlockhashNotExpired: {"code":7,"message":"stored nonce is still in recent_blockhashes"},
            nonceUnexpectedBlockhashValue: {"code":8,"message":"specified nonce does not match stored nonce"}
        }
    }),
    // solana-program/token at 31646dce3df0
    token: () => ({
        name: "token",
        address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        instructions: {
            initializeMint: {"accounts":[{"name":"mint","writable":true},{"name":"rent","default":{"address":"SysvarRent111111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u8","value":0},{"name":"decimals","type":"u8"},{"name":"mintAuthority","type":"address"},{"name":"freezeAuthority","type":{"kind":"option","item":"address"},"default":{"value":null}}],"discriminators":[{"field":"discriminator"}]},
            initializeAccount: {"accounts":[{"name":"account","writable":true},{"name":"mint"},{"name":"owner"},{"name":"rent","default":{"address":"SysvarRent111111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u8","value":1}],"discriminators":[{"field":"discriminator"}]},
            initializeMultisig: {"accounts":[{"name":"multisig","writable":true},{"name":"rent","default":{"address":"SysvarRent111111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u8","value":2},{"name":"m","type":"u8"}],"remainingAccounts":[{"arg":"signers"}],"discriminators":[{"field":"discriminator"}]},
            transfer: {"accounts":[{"name":"source","writable":true},{"name":"destination","writable":true},{"name":"authority","signer":"either","default":{"identity":true}}],"args":[{"name":"discriminator","type":"u8","value":3},{"name":"amount","type":"u64"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            approve: {"accounts":[{"name":"source","writable":true},{"name":"delegate"},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":4},{"name":"amount","type":"u64"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            revoke: {"accounts":[{"name":"source","writable":true},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":5}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            setAuthority: {"accounts":[{"name":"owned","writable":true},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":6},{"name":"authorityType","type":{"kind":"enum","variants":["mintTokens","freezeAccount","accountOwner","closeAccount"]}},{"name":"newAuthority","type":{"kind":"option","item":"address"}}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            mintTo: {"accounts":[{"name":"mint","writable":true},{"name":"token","writable":true},{"name":"mintAuthority","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":7},{"name":"amount","type":"u64"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            burn: {"accounts":[{"name":"account","writable":true},{"name":"mint","writable":true},{"name":"authority","signer":"either","default":{"identity":true}}],"args":[{"name":"discriminator","type":"u8","value":8},{"name":"amount","type":"u64"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            closeAccount: {"accounts":[{"name":"account","writable":true},{"name":"destination","writable":true},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":9}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            freezeAccount: {"accounts":[{"name":"account","writable":true},{"name":"mint"},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":10}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            thawAccount: {"accounts":[{"name":"account","writable":true},{"name":"mint"},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":11}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            transferChecked: {"accounts":[{"name":"source","writable":true},{"name":"mint"},{"name":"destination","writable":true},{"name":"authority","signer":"either","default":{"identity":true}}],"args":[{"name":"discriminator","type":"u8","value":12},{"name":"amount","type":"u64"},{"name":"decimals","type":"u8"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            approveChecked: {"accounts":[{"name":"source","writable":true},{"name":"mint"},{"name":"delegate"},{"name":"owner","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":13},{"name":"amount","type":"u64"},{"name":"decimals","type":"u8"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            mintToChecked: {"accounts":[{"name":"mint","writable":true},{"name":"token","writable":true},{"name":"mintAuthority","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":14},{"name":"amount","type":"u64"},{"name":"decimals","type":"u8"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            burnChecked: {"accounts":[{"name":"account","writable":true},{"name":"mint","writable":true},{"name":"authority","signer":"either","default":{"identity":true}}],"args":[{"name":"discriminator","type":"u8","value":15},{"name":"amount","type":"u64"},{"name":"decimals","type":"u8"}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            initializeAccount2: {"accounts":[{"name":"account","writable":true},{"name":"mint"},{"name":"rent","default":{"address":"SysvarRent111111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u8","value":16},{"name":"owner","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            syncNative: {"optionalAccounts":"omitted","accounts":[{"name":"account","writable":true},{"name":"rent","optional":true,"default":{"address":"SysvarRent111111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u8","value":17}],"discriminators":[{"field":"discriminator"}]},
            initializeAccount3: {"accounts":[{"name":"account","writable":true},{"name":"mint"}],"args":[{"name":"discriminator","type":"u8","value":18},{"name":"owner","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            initializeMultisig2: {"accounts":[{"name":"multisig","writable":true}],"args":[{"name":"discriminator","type":"u8","value":19},{"name":"m","type":"u8"}],"remainingAccounts":[{"arg":"signers"}],"discriminators":[{"field":"discriminator"}]},
            initializeMint2: {"accounts":[{"name":"mint","writable":true}],"args":[{"name":"discriminator","type":"u8","value":20},{"name":"decimals","type":"u8"},{"name":"mintAuthority","type":"address"},{"name":"freezeAuthority","type":{"kind":"option","item":"address"},"default":{"value":null}}],"discriminators":[{"field":"discriminator"}]},
            getAccountDataSize: {"accounts":[{"name":"mint"}],"args":[{"name":"discriminator","type":"u8","value":21}],"discriminators":[{"field":"discriminator"}]},
            initializeImmutableOwner: {"accounts":[{"name":"account","writable":true}],"args":[{"name":"discriminator","type":"u8","value":22}],"discriminators":[{"field":"discriminator"}]},
            amountToUiAmount: {"accounts":[{"name":"mint"}],"args":[{"name":"discriminator","type":"u8","value":23},{"name":"amount","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            uiAmountToAmount: {"accounts":[{"name":"mint"}],"args":[{"name":"discriminator","type":"u8","value":24},{"name":"uiAmount","type":{"kind":"utf8","maxLength":4096,"remainder":true}}],"discriminators":[{"field":"discriminator"}]},
            withdrawExcessLamports: {"accounts":[{"name":"source","writable":true},{"name":"destination","writable":true},{"name":"authority","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":38}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            unwrapLamports: {"accounts":[{"name":"source","writable":true},{"name":"destination","writable":true},{"name":"authority","signer":"either"}],"args":[{"name":"discriminator","type":"u8","value":45},{"name":"amount","type":{"kind":"option","item":"u64"},"default":{"value":null}}],"remainingAccounts":[{"arg":"multiSigners","signer":true}],"discriminators":[{"field":"discriminator"}]},
            batch: {"accounts":[],"args":[{"name":"discriminator","type":"u8","value":255},{"name":"data","type":{"kind":"array","item":{"kind":"struct","fields":[["numberOfAccounts","u8"],["instructionData",{"kind":"bytes","maxLength":255,"prefix":"u8"}]]},"maxLength":4096,"remainder":true}}],"discriminators":[{"field":"discriminator"}]}
        },
        accounts: {
            mint: {"type":{"kind":"struct","fields":[["mintAuthority",{"kind":"option","item":"address","tag":"u32","fixed":true}],["supply","u64"],["decimals","u8"],["isInitialized","bool"],["freezeAuthority",{"kind":"option","item":"address","tag":"u32","fixed":true}]]},"size":82,"discriminators":[{"size":82}]},
            token: {"type":{"kind":"struct","fields":[["mint","address"],["owner","address"],["amount","u64"],["delegate",{"kind":"option","item":"address","tag":"u32","fixed":true}],["state",{"kind":"enum","variants":["uninitialized","initialized","frozen"]}],["isNative",{"kind":"option","item":"u64","tag":"u32","fixed":true}],["delegatedAmount","u64"],["closeAuthority",{"kind":"option","item":"address","tag":"u32","fixed":true}]]},"size":165,"discriminators":[{"size":165}]},
            multisig: {"type":{"kind":"struct","fields":[["m","u8"],["n","u8"],["isInitialized","bool"],["signers",{"kind":"array","item":"address","length":11}]]},"size":355,"discriminators":[{"size":355}]}
        },
        errors: {
            notRentExempt: {"code":0,"message":"Lamport balance below rent-exempt threshold"},
            insufficientFunds: {"code":1,"message":"Insufficient funds"},
            invalidMint: {"code":2,"message":"Invalid Mint"},
            mintMismatch: {"code":3,"message":"Account not associated with this Mint"},
            ownerMismatch: {"code":4,"message":"Owner does not match"},
            fixedSupply: {"code":5,"message":"Fixed supply"},
            alreadyInUse: {"code":6,"message":"Already in use"},
            invalidNumberOfProvidedSigners: {"code":7,"message":"Invalid number of provided signers"},
            invalidNumberOfRequiredSigners: {"code":8,"message":"Invalid number of required signers"},
            uninitializedState: {"code":9,"message":"State is unititialized"},
            nativeNotSupported: {"code":10,"message":"Instruction does not support native tokens"},
            nonNativeHasBalance: {"code":11,"message":"Non-native account can only be closed if its balance is zero"},
            invalidInstruction: {"code":12,"message":"Invalid instruction"},
            invalidState: {"code":13,"message":"State is invalid for requested operation"},
            overflow: {"code":14,"message":"Operation overflowed"},
            authorityTypeNotSupported: {"code":15,"message":"Account does not support specified authority type"},
            mintCannotFreeze: {"code":16,"message":"This token mint cannot freeze accounts"},
            accountFrozen: {"code":17,"message":"Account is frozen"},
            mintDecimalsMismatch: {"code":18,"message":"The provided decimals value different from the Mint decimals"},
            nonNativeNotSupported: {"code":19,"message":"Instruction does not support non-native tokens"}
        }
    }),
    // solana-program/token at 31646dce3df0
    associatedToken: () => ({
        name: "associatedToken",
        address: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        instructions: {
            createAssociatedToken: {"accounts":[{"name":"payer","signer":true,"writable":true,"default":{"payer":true}},{"name":"ata","writable":true,"default":{"pda":"associatedToken","seeds":{"owner":{"account":"owner"},"tokenProgram":{"account":"tokenProgram"},"mint":{"account":"mint"}}}},{"name":"owner"},{"name":"mint"},{"name":"systemProgram","default":{"address":"11111111111111111111111111111111"}},{"name":"tokenProgram","default":{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"}}],"args":[{"name":"discriminator","type":"u8","value":0}],"discriminators":[{"field":"discriminator"}]},
            createAssociatedTokenIdempotent: {"accounts":[{"name":"payer","signer":true,"writable":true,"default":{"payer":true}},{"name":"ata","writable":true,"default":{"pda":"associatedToken","seeds":{"owner":{"account":"owner"},"tokenProgram":{"account":"tokenProgram"},"mint":{"account":"mint"}}}},{"name":"owner"},{"name":"mint"},{"name":"systemProgram","default":{"address":"11111111111111111111111111111111"}},{"name":"tokenProgram","default":{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"}}],"args":[{"name":"discriminator","type":"u8","value":1}],"discriminators":[{"field":"discriminator"}]},
            recoverNestedAssociatedToken: {"accounts":[{"name":"nestedAssociatedAccountAddress","writable":true,"default":{"pda":"associatedToken","seeds":{"owner":{"account":"ownerAssociatedAccountAddress"},"tokenProgram":{"account":"tokenProgram"},"mint":{"account":"nestedTokenMintAddress"}}}},{"name":"nestedTokenMintAddress"},{"name":"destinationAssociatedAccountAddress","writable":true,"default":{"pda":"associatedToken","seeds":{"owner":{"account":"walletAddress"},"tokenProgram":{"account":"tokenProgram"},"mint":{"account":"nestedTokenMintAddress"}}}},{"name":"ownerAssociatedAccountAddress","default":{"pda":"associatedToken","seeds":{"owner":{"account":"walletAddress"},"tokenProgram":{"account":"tokenProgram"},"mint":{"account":"ownerTokenMintAddress"}}}},{"name":"ownerTokenMintAddress"},{"name":"walletAddress","signer":true,"writable":true},{"name":"tokenProgram","default":{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"}}],"args":[{"name":"discriminator","type":"u8","value":2}],"discriminators":[{"field":"discriminator"}]}
        },
        pdas: {
            associatedToken: {"seeds":[{"name":"owner","type":"address"},{"name":"tokenProgram","type":"address"},{"name":"mint","type":"address"}]}
        },
        errors: {
            invalidOwner: {"code":0,"message":"Associated token account owner does not match address derivation"}
        }
    }),
    // solana-program/compute-budget at e189b8ca25ec
    computeBudget: () => ({
        name: "computeBudget",
        address: "ComputeBudget111111111111111111111111111111",
        instructions: {
            requestUnits: {"accounts":[],"args":[{"name":"discriminator","type":"u8","value":0},{"name":"units","type":"u32"},{"name":"additionalFee","type":"u32"}],"discriminators":[{"field":"discriminator"}]},
            requestHeapFrame: {"accounts":[],"args":[{"name":"discriminator","type":"u8","value":1},{"name":"bytes","type":"u32"}],"discriminators":[{"field":"discriminator"}]},
            setComputeUnitLimit: {"accounts":[],"args":[{"name":"discriminator","type":"u8","value":2},{"name":"units","type":"u32"}],"discriminators":[{"field":"discriminator"}]},
            setComputeUnitPrice: {"accounts":[],"args":[{"name":"discriminator","type":"u8","value":3},{"name":"microLamports","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            setLoadedAccountsDataSizeLimit: {"accounts":[],"args":[{"name":"discriminator","type":"u8","value":4},{"name":"accountDataSizeLimit","type":"u32"}],"discriminators":[{"field":"discriminator"}]}
        }
    }),
    // solana-program/memo at 4a487432a7a5
    memo: () => ({
        name: "memo",
        address: "Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH",
        instructions: {
            addMemo: {"accounts":[],"args":[{"name":"memo","type":{"kind":"utf8","maxLength":4096,"remainder":true}}],"remainingAccounts":[{"arg":"signers","signer":true}],"discriminators":[]}
        }
    }),
    // solana-program/address-lookup-table at 03b77b9e852c
    addressLookupTable: () => ({
        name: "addressLookupTable",
        address: "AddressLookupTab1e1111111111111111111111111",
        instructions: {
            createLookupTable: {"accounts":[{"name":"address","writable":true,"default":{"pda":"addressLookupTable","seeds":{"authority":{"account":"authority"},"recentSlot":{"arg":"recentSlot"}}}},{"name":"authority","default":{"identity":true}},{"name":"payer","signer":"either","writable":true,"default":{"account":"authority"}},{"name":"systemProgram","default":{"address":"11111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u32","value":0},{"name":"recentSlot","type":"u64"},{"name":"bump","type":"u8","default":{"bump":"address"}}],"discriminators":[{"field":"discriminator"}],"byteDeltas":[{"value":56}]},
            freezeLookupTable: {"accounts":[{"name":"address","writable":true},{"name":"authority","signer":true,"default":{"identity":true}}],"args":[{"name":"discriminator","type":"u32","value":1}],"discriminators":[{"field":"discriminator"}]},
            extendLookupTable: {"accounts":[{"name":"address","writable":true},{"name":"authority","signer":true,"default":{"identity":true}},{"name":"payer","signer":true,"writable":true,"default":{"payer":true}},{"name":"systemProgram","default":{"address":"11111111111111111111111111111111"}}],"args":[{"name":"discriminator","type":"u32","value":2},{"name":"addresses","type":{"kind":"array","item":"address","maxLength":4096,"prefix":"u64"}}],"discriminators":[{"field":"discriminator"}],"byteDeltas":[{"value":{"resolver":"resolveExtendLookupTableBytes"},"header":false}]},
            deactivateLookupTable: {"accounts":[{"name":"address","writable":true},{"name":"authority","signer":true,"default":{"identity":true}}],"args":[{"name":"discriminator","type":"u32","value":3}],"discriminators":[{"field":"discriminator"}]},
            closeLookupTable: {"accounts":[{"name":"address","writable":true},{"name":"authority","signer":true,"default":{"identity":true}},{"name":"recipient","writable":true}],"args":[{"name":"discriminator","type":"u32","value":4}],"discriminators":[{"field":"discriminator"}]}
        },
        accounts: {
            addressLookupTable: {"type":{"kind":"struct","fields":[["discriminator","u32"],["deactivationSlot","u64"],["lastExtendedSlot","u64"],["lastExtendedSlotStartIndex","u8"],["authority",{"kind":"option","item":"address","tag":"u8","fixed":true}],["padding","u16"],["addresses",{"kind":"array","item":"address","maxLength":65536,"remainder":true}]]},"discriminators":[{"field":"discriminator","value":1}],"fixed":{"discriminator":1,"padding":0},"pda":"addressLookupTable"}
        },
        pdas: {
            addressLookupTable: {"seeds":[{"name":"authority","type":"address"},{"name":"recentSlot","type":"u64"}]}
        }
    }),
    // solana-program/stake at ba25b6c883e0
    stake: () => ({
        name: "stake",
        address: "Stake11111111111111111111111111111111111111",
        instructions: {
            initialize: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true}],"args":[{"name":"discriminator","type":"u32","value":0},{"name":"arg0","type":{"kind":"struct","fields":[["staker","address"],["withdrawer","address"]]}},{"name":"arg1","type":{"kind":"struct","fields":[["unixTimestamp","i64"],["epoch","u64"],["custodian","address"]]}}],"discriminators":[{"field":"discriminator"}]},
            authorize: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"authority","signer":true},{"name":"lockupAuthority","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":1},{"name":"arg0","type":"address"},{"name":"arg1","type":{"kind":"enum","variants":["staker","withdrawer"],"tag":"u32"}}],"discriminators":[{"field":"discriminator"}]},
            delegateStake: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"vote"},{"name":"stakeAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":2}],"discriminators":[{"field":"discriminator"}]},
            split: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"splitStake","writable":true},{"name":"stakeAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":3},{"name":"args","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            withdraw: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"recipient","writable":true},{"name":"withdrawAuthority","signer":true},{"name":"lockupAuthority","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":4},{"name":"args","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            deactivate: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"stakeAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":5}],"discriminators":[{"field":"discriminator"}]},
            setLockup: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"authority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":6},{"name":"unixTimestamp","type":{"kind":"option","item":"i64"}},{"name":"epoch","type":{"kind":"option","item":"u64"}},{"name":"custodian","type":{"kind":"option","item":"address"}}],"discriminators":[{"field":"discriminator"}]},
            merge: {"optionalAccounts":"omitted","accounts":[{"name":"destinationStake","writable":true},{"name":"sourceStake","writable":true},{"name":"stakeAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":7}],"discriminators":[{"field":"discriminator"}]},
            authorizeWithSeed: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"base","signer":true},{"name":"lockupAuthority","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":8},{"name":"newAuthorizedPubkey","type":"address"},{"name":"stakeAuthorize","type":{"kind":"enum","variants":["staker","withdrawer"],"tag":"u32"}},{"name":"authoritySeed","type":{"kind":"utf8","maxLength":4096,"prefix":"u64"}},{"name":"authorityOwner","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            initializeChecked: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"stakeAuthority"},{"name":"withdrawAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":9}],"discriminators":[{"field":"discriminator"}]},
            authorizeChecked: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"authority","signer":true},{"name":"newAuthority","signer":true},{"name":"lockupAuthority","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":10},{"name":"stakeAuthorize","type":{"kind":"enum","variants":["staker","withdrawer"],"tag":"u32"}}],"discriminators":[{"field":"discriminator"}]},
            authorizeCheckedWithSeed: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"base","signer":true},{"name":"newAuthority","signer":true},{"name":"lockupAuthority","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":11},{"name":"stakeAuthorize","type":{"kind":"enum","variants":["staker","withdrawer"],"tag":"u32"}},{"name":"authoritySeed","type":{"kind":"utf8","maxLength":4096,"prefix":"u64"}},{"name":"authorityOwner","type":"address"}],"discriminators":[{"field":"discriminator"}]},
            setLockupChecked: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"authority","signer":true},{"name":"newAuthority","signer":true,"optional":true}],"args":[{"name":"discriminator","type":"u32","value":12},{"name":"unixTimestamp","type":{"kind":"option","item":"i64"}},{"name":"epoch","type":{"kind":"option","item":"u64"}}],"discriminators":[{"field":"discriminator"}]},
            getMinimumDelegation: {"optionalAccounts":"omitted","accounts":[],"args":[{"name":"discriminator","type":"u32","value":13}],"discriminators":[{"field":"discriminator"}]},
            deactivateDelinquent: {"optionalAccounts":"omitted","accounts":[{"name":"stake","writable":true},{"name":"delinquentVote"},{"name":"referenceVote"}],"args":[{"name":"discriminator","type":"u32","value":14}],"discriminators":[{"field":"discriminator"}]},
            moveStake: {"optionalAccounts":"omitted","accounts":[{"name":"sourceStake","writable":true},{"name":"destinationStake","writable":true},{"name":"stakeAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":16},{"name":"args","type":"u64"}],"discriminators":[{"field":"discriminator"}]},
            moveLamports: {"optionalAccounts":"omitted","accounts":[{"name":"sourceStake","writable":true},{"name":"destinationStake","writable":true},{"name":"stakeAuthority","signer":true}],"args":[{"name":"discriminator","type":"u32","value":17},{"name":"args","type":"u64"}],"discriminators":[{"field":"discriminator"}]}
        },
        accounts: {
            stakeStateAccount: {"type":{"kind":"struct","fields":[["state",{"kind":"union","variants":[[0,{"kind":"struct","fields":[]}],[1,{"kind":"tuple","items":[{"kind":"struct","fields":[["rentExemptReserve","u64"],["authorized",{"kind":"struct","fields":[["staker","address"],["withdrawer","address"]]}],["lockup",{"kind":"struct","fields":[["unixTimestamp","i64"],["epoch","u64"],["custodian","address"]]}]]}]}],[2,{"kind":"tuple","items":[{"kind":"struct","fields":[["rentExemptReserve","u64"],["authorized",{"kind":"struct","fields":[["staker","address"],["withdrawer","address"]]}],["lockup",{"kind":"struct","fields":[["unixTimestamp","i64"],["epoch","u64"],["custodian","address"]]}]]},{"kind":"struct","fields":[["delegation",{"kind":"struct","fields":[["voterPubkey","address"],["stake","u64"],["activationEpoch","u64"],["deactivationEpoch","u64"],["reserved",{"kind":"array","item":"u8","length":8}]]}],["creditsObserved","u64"]]},{"kind":"struct","fields":[["bits","u8"]]}]}],[3,{"kind":"struct","fields":[]}]],"names":["uninitialized","initialized","stake","rewardsPool"],"tag":"u32"}]]}}
        },
        errors: {
            noCreditsToRedeem: {"code":0,"message":"Not enough credits to redeem"},
            lockupInForce: {"code":1,"message":"Lockup has not yet expired"},
            alreadyDeactivated: {"code":2,"message":"Stake already deactivated"},
            tooSoonToRedelegate: {"code":3,"message":"One re-delegation permitted per epoch"},
            insufficientStake: {"code":4,"message":"Split amount is more than is staked"},
            mergeTransientStake: {"code":5,"message":"Stake account with transient stake cannot be merged"},
            mergeMismatch: {"code":6,"message":"Stake account merge failed due to different authority, lockups or state"},
            custodianMissing: {"code":7,"message":"Custodian address not present"},
            custodianSignatureMissing: {"code":8,"message":"Custodian signature not present"},
            insufficientReferenceVotes: {"code":9,"message":"Insufficient voting activity in the reference vote account"},
            voteAddressMismatch: {"code":10,"message":"Stake account is not delegated to the provided vote account"},
            minimumDelinquentEpochsForDeactivationNotMet: {"code":11,"message":"Stake account has not been delinquent for the minimum epochs required for deactivation"},
            insufficientDelegation: {"code":12,"message":"Delegation amount is less than the minimum"},
            redelegateTransientOrInactiveStake: {"code":13,"message":"Stake account with transient or inactive stake cannot be redelegated"},
            redelegateToSameVoteAccount: {"code":14,"message":"Stake redelegation to the same vote account is not permitted"},
            redelegatedStakeMustFullyActivateBeforeDeactivationIsPermitted: {"code":15,"message":"Redelegated stake must be fully activated before deactivation"},
            epochRewardsActive: {"code":16,"message":"Stake action is not permitted while the epoch rewards period is active"}
        }
    })
};
const resolvers = { addressLookupTable: { resolveExtendLookupTableBytes: scope => 32 * scope.argument("addresses").length } };
const shared = new Map();
function client(name, options) {
    if (options === undefined || options === null) {
        let program = shared.get(name);
        if (program === undefined) shared.set(name, program = defineArtemisProgram(definitions[name](), { resolvers: resolvers[name] }));
        return program;
    }
    if (typeof options !== "object") throw new TypeError("Expected an options object");
    return defineArtemisProgram(definitions[name](), { ...options, resolvers: { ...resolvers[name], ...options.resolvers } });
}
const artemisSystemProgram = options => client("system", options);
const artemisTokenProgram = options => client("token", options);
const artemisAssociatedTokenProgram = options => client("associatedToken", options);
const artemisComputeBudgetProgram = options => client("computeBudget", options);
const artemisMemoProgram = options => client("memo", options);
const artemisAddressLookupTableProgram = options => client("addressLookupTable", options);
const artemisStakeProgram = options => client("stake", options);
/** The definition a bundled client is compiled from, as fresh data. */
function artemisSolanaProgramDefinition(name) {
    if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(definitions, name)) throw new TypeError("No bundled program named " + String(name));
    return definitions[name]();
}

module.exports = { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisMemoProgram, artemisAddressLookupTableProgram, artemisStakeProgram, artemisSolanaProgramDefinition };
