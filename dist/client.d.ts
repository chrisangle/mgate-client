import type { CallOptions, ChatResult, FilesOptions, FilesResult, JsonOptions, JsonResult, MgateClientOptions, Msg } from './types.js';
export declare const MAX_ATTACHMENT_BYTES: number;
export declare function createMgateClient(o: MgateClientOptions): {
    /** One plain chat call (roles are passed through); fresh thread, not streamed, no retries: the caller decides. */
    chat(messages: Msg[], opts?: CallOptions): Promise<ChatResult>;
    /** One call that must return JSON satisfying `schema` (and `check`), retried with a corrective note. */
    json<T = unknown>(messages: Msg[], opts: JsonOptions<T>): Promise<JsonResult<T>>;
    /** One call that must return files in the `@@write_file` envelope; files that are COMPLETE survive a cut reply. */
    files(messages: Msg[], opts?: FilesOptions): Promise<FilesResult>;
};
export type MgateClient = ReturnType<typeof createMgateClient>;
