// A bundle built without Kit: asking for a package is an error.
export const createRequire = () => name => { throw new Error("Not bundled: " + name); };
