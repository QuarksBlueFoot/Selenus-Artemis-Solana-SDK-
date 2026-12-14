// The benchmark header names the machine; on the phone that is the device and its chip.
export const cpus = () => [{ model: globalThis.__device || "unknown device" }];
export const platform = () => "android";
export const arch = () => "arm64";
