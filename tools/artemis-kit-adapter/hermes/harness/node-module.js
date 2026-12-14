// A benchmark asks for Kit by the folder it is installed in. Here Kit's React
// Native build is part of the bundle, resolved the way Metro resolves it.
import * as kit from "@solana/kit";
import * as rpcSpecTypes from "@solana/rpc-spec-types";
const bundled = { "@solana/kit": kit, "@solana/rpc-spec-types": rpcSpecTypes };
export const createRequire = () => name => {
    if (name in bundled) return bundled[name];
    throw new Error("Not bundled: " + name);
};
