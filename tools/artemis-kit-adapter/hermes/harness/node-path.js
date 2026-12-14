export const resolve = (...parts) => parts.join("/");
export const join = resolve;
export const dirname = path => path.split("/").slice(0, -1).join("/");
