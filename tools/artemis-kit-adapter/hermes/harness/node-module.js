// A benchmark asks for Kit by the folder it is installed in. Here Kit's React
// Native build is part of the bundle, resolved the way Metro resolves it, and
// so are the libraries a benchmark sets beside Artemis where Kit has nothing.
import * as kit from "@solana/kit";
import * as rpcSpecTypes from "@solana/rpc-spec-types";
import * as sysvars from "@solana/sysvars";
import * as mlDsa from "@noble/post-quantum/ml-dsa.js";
import * as sha3 from "@noble/hashes/sha3.js";
// @solana/sysvars is not re-exported by @solana/kit; Kit 8.6.0 depends on it, so it is installed beside it.
const bundled = { "@solana/kit": kit, "@solana/rpc-spec-types": rpcSpecTypes, "@solana/sysvars": sysvars, "@noble/post-quantum/ml-dsa.js": mlDsa, "@noble/hashes/sha3.js": sha3 };
export const createRequire = () => name => {
    if (name in bundled) return bundled[name];
    throw new Error("Not bundled: " + name);
};
