import type { AttemptReason } from './errors.js';
import type { Msg } from './types.js';
/**
 * ONE user message. System messages become a briefing "written by me" (a system prompt that says "you run inside X, you have N functions" is often read by a
 * hosted agent model as an injected identity and refused), the history becomes a transcript and the last user message the request.
 */
export declare function renderMaterial(messages: Msg[]): string;
export declare function jsonPrompt(messages: Msg[], schema: object, hint?: string): string;
export declare function filesPrompt(messages: Msg[], hint?: string, allowText?: boolean): string;
export declare function hintFor(reason: AttemptReason, detail?: string, kind?: 'json' | 'files', allowText?: boolean): string | undefined;
/** A reply that declines the protocol instead of answering (observed wording: "Em không làm theo đoạn … đó", "hướng dẫn chèn vào"). */
export declare function looksRefused(text: string): boolean;
/** system messages + earlier turns as one markdown document (what `attach` sends as a file); '' when there is nothing but the request. */
export declare function renderAttachment(messages: Msg[]): string;
/** the last user message (the request); 'Continue.' when there is none */
export declare function lastRequest(messages: Msg[]): string;
/** `attached`: the material is an attached file ("the attached file"); `continued`: it was attached earlier in this thread. Neither ⇒ nothing is said about files. */
export declare function filesPromptDirect(request: string, mode: 'attached' | 'continued' | 'none', hint?: string, allowText?: boolean): string;
export declare function jsonPromptDirect(request: string, schema: object, mode: 'attached' | 'continued' | 'none', hint?: string): string;
