/**
 * File envelope:   @@write_file <relative path>\n<raw content>\n@@end
 * A file counts as COMPLETE only when its own `@@end` line is present, so a cut reply keeps every file that was finished.
 */
export interface ParsedFiles {
    files: Array<{
        path: string;
        content: string;
    }>;
    rejected: string[];
    incomplete: string[];
    text: string;
    hasEnvelope: boolean;
}
/** Untrusted path from a model: relative, no `..`, no absolute/drive/home forms, no backslashes or control characters. */
export declare function isSafeRelativePath(p: string): boolean;
export declare function parseEnvelope(text: string, accept?: (path: string) => boolean): ParsedFiles;
