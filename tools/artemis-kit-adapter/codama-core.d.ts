import type { ArtemisProgram, ArtemisProgramDefinition, ArtemisProgramOptions } from "./programs.cjs";

export interface ArtemisCodamaOptions {
    /** A program of the IDL other than its main one, by name. */
    readonly program?: string;
    /** Bound on text, bytes and counts in instruction data that the IDL leaves open. Default 4096. */
    readonly maxLength?: number;
    /** The same bound for account data. Default 65536. */
    readonly maxAccountLength?: number;
    /**
     * Leave out an instruction, account type or derived address this reader
     * cannot express and list it under `unsupported`, in place of failing.
     */
    readonly skipUnsupported?: boolean;
}
/** What the reader left out when asked to skip. */
export interface ArtemisCodamaUnsupported { readonly group: string; readonly name: string; readonly path: string; readonly reason: string }

/** Raised for a node this reader cannot express, naming it and where it is. */
export class ArtemisCodamaError extends Error {
    readonly path: string;
}

/**
 * The program definition a Codama IDL describes: plain data that
 * defineArtemisProgram accepts and that can be stored or inspected.
 */
export function artemisProgramDefinitionFromCodama(root: unknown, options?: ArtemisCodamaOptions): ArtemisProgramDefinition & { readonly unsupported?: readonly ArtemisCodamaUnsupported[] };

/** A program client straight from a Codama IDL. Instructions and accounts are looked up by name at run time. */
export function artemisProgramFromCodama(root: unknown, options?: ArtemisCodamaOptions & ArtemisProgramOptions): ArtemisProgram;
