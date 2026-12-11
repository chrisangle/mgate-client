import { randomUUID } from 'node:crypto';
import { parseEnvelope } from './envelope.js';
import { errorFromGateway, MgateError } from './errors.js';
import { extractJson } from './extract.js';
import { nodeFetch } from './transport.js';
import { filesPrompt, filesPromptDirect, hintFor, jsonPrompt, jsonPromptDirect, lastRequest, looksRefused, renderAttachment } from './prompt.js';
import { checkSchema } from './schema.js';
const DEFAULTS = { timeoutMs: 600_000, firstTokenSecs: 180, maxAttempts: 3 };
const MAX_ATTEMPTS_CAP = 5;
const MAX_RETRY_WAIT_MS = 30_000;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // contract: context_files.max_file_bytes
const realSleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});
export function createMgateClient(o) {
    if (!o.baseUrl || !/^https?:\/\//.test(o.baseUrl))
        throw new MgateError('bad_request', 'baseUrl must be an http(s) URL.');
    if (!o.apiKey)
        throw new MgateError('bad_request', 'apiKey is required.');
    const fetchFn = o.fetch ?? nodeFetch;
    const sleep = o.sleep ?? realSleep;
    if (!o.model || typeof o.model !== 'string')
        throw new MgateError('bad_request', 'model is required (the model name the gateway lists).');
    const model = o.model;
    const timeoutMs = o.timeoutMs ?? DEFAULTS.timeoutMs;
    const firstTokenSecs = o.firstTokenSecs ?? DEFAULTS.firstTokenSecs;
    if (!Number.isInteger(firstTokenSecs) || firstTokenSecs < 10 || firstTokenSecs > 180)
        throw new MgateError('bad_request', 'firstTokenSecs must be an integer 10..180.');
    const base = o.baseUrl.replace(/\/+$/, '');
    const url = base + '/v1/chat/completions';
    const responsesUrl = base + '/v1/responses';
    const secrets = [o.apiKey];
    /** The SSE body of POST /v1/responses (stream:true): the answer is in `response.completed`; an `error` event is a failure after the stream opened (HTTP stayed 200). */
    function readResponsesStream(raw, httpStatus, requestId) {
        for (const block of raw.split(/\r?\n\r?\n/)) {
            const name = /^event: (.+)$/m.exec(block)?.[1]?.trim();
            const dataLine = /^data: (.+)$/m.exec(block)?.[1];
            if (!name || !dataLine)
                continue;
            let data;
            try {
                data = JSON.parse(dataLine);
            }
            catch {
                continue;
            }
            if (name === 'response.completed') {
                const text = data?.response?.output?.[0]?.content?.[0]?.text;
                if (typeof text !== 'string' || !text.trim())
                    throw new MgateError('upstream_error', 'm-Gate returned an empty answer.', { retryable: true, status: httpStatus, requestId });
                return { text, requestId, ...(typeof data?.response?.id === 'string' ? { responseId: data.response.id } : {}) };
            }
            if (name === 'error') {
                const code = String(data?.code ?? '').toUpperCase();
                const status = code === 'QUOTA_EXHAUSTED' || code === 'QUEUE_FULL' ? 429 : code === 'PROVIDER_TIMEOUT' || code === 'GENERATION_TIMEOUT' ? 504 : code === 'NOT_FOUND' || code === 'PREVIOUS_RESPONSE_NOT_FOUND' ? 404 : code === 'UNAUTHORIZED' || code === 'PROVIDER_AUTH' ? 401 : code === 'KEY_RESTRICTED' ? 403 : 502;
                throw errorFromGateway(status, { error: { code, message: data?.message } }, { requestId, secrets });
            }
        }
        throw new MgateError('network', 'The stream from m-Gate ended before the answer was complete.', { retryable: true, requestId });
    }
    /** ONE request. Everything that is not a good answer is thrown as a MgateError (never carrying the key, the prompt or the reply). */
    async function requestOnce(turn, timeout, signal) {
        const requestId = randomUUID();
        const t = Array.isArray(turn) ? null : turn;
        const viaResponses = !!t && (t.previous !== undefined || t.thread === true);
        const fileData = t?.file !== undefined ? `data:text/markdown;base64,${Buffer.from(t.file, 'utf8').toString('base64')}` : undefined;
        const metadata = { mgate_fresh_thread: 'true', mgate_first_token_secs: String(firstTokenSecs) };
        let body;
        if (viaResponses && t) {
            body = {
                model,
                input: [{ role: 'user', content: [{ type: 'input_text', text: t.text }, ...(fileData ? [{ type: 'input_file', filename: 'material.md', file_data: fileData }] : [])] }],
                ...(t.previous !== undefined ? { previous_response_id: t.previous } : {}),
                store: true,
                stream: true, // SSE: header + events arrive at once, so a proxy that cuts silent requests (Cloudflare ~125 s) keeps the connection
                metadata: { mgate_first_token_secs: String(firstTokenSecs) },
            };
        }
        else if (t) {
            const content = fileData ? [{ type: 'text', text: t.text }, { type: 'file', file: { filename: 'material.md', file_data: fileData } }] : t.text;
            body = { model, stream: false, messages: [{ role: 'user', content }], metadata };
        }
        else {
            body = { model, stream: false, messages: turn, metadata };
        }
        const ac = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeout);
        const onAbort = () => ac.abort();
        if (signal?.aborted) {
            clearTimeout(timer);
            throw new MgateError('network', 'The request was aborted by the caller.', { requestId });
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
            let res;
            let raw;
            try {
                res = await fetchFn(viaResponses ? responsesUrl : url, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', authorization: `Bearer ${o.apiKey}`, 'x-request-id': requestId, ...(viaResponses ? { accept: 'text/event-stream' } : {}) },
                    body: JSON.stringify(body),
                    signal: ac.signal,
                });
                raw = await res.text();
            }
            catch {
                if (timedOut)
                    throw new MgateError('timeout', `No answer from m-Gate within ${Math.round(timeout / 1000)} s.`, { retryable: true, requestId });
                if (signal?.aborted)
                    throw new MgateError('network', 'The request was aborted by the caller.', { requestId });
                throw new MgateError('network', 'Network error talking to m-Gate.', { retryable: true, requestId });
            }
            if (viaResponses && res.ok && /text\/event-stream/i.test(res.headers.get('content-type') ?? ''))
                return readResponsesStream(raw, res.status, requestId);
            let parsed;
            try {
                parsed = JSON.parse(raw);
            }
            catch {
                parsed = undefined;
            }
            if (!res.ok)
                throw errorFromGateway(res.status, parsed, { retryAfter: res.headers.get('retry-after'), requestId, secrets });
            const p = parsed;
            if (p?.error)
                throw errorFromGateway(502, parsed, { requestId, secrets });
            const content = viaResponses ? p?.output?.[0]?.content?.[0]?.text : p?.choices?.[0]?.message?.content;
            if (typeof content !== 'string' || !content.trim())
                throw new MgateError('upstream_error', 'm-Gate returned an empty answer.', { retryable: true, status: res.status, requestId });
            return { text: content, requestId, ...(viaResponses && typeof p?.id === 'string' ? { responseId: p.id } : {}) };
        }
        finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        }
    }
    /** The retry loop shared by json() and files(): every attempt is a fresh request with the FULL context plus a corrective note. */
    async function attempts(kind, opts, build, evaluate, allowText = false) {
        const max = Math.min(Math.max(opts.maxAttempts ?? DEFAULTS.maxAttempts, 1), MAX_ATTEMPTS_CAP);
        const deadline = Date.now() + (o.totalTimeoutMs ?? max * timeoutMs);
        const reasons = [];
        let hint;
        let last;
        for (let n = 1; n <= max; n++) {
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                throw new MgateError('timeout', 'The total time allowed for this call ran out.', { retryable: false, attempts: n - 1 });
            const t0 = Date.now();
            const emit = (e) => opts.onAttempt?.({ attempt: n, maxAttempts: max, ms: Date.now() - t0, ...e });
            let text;
            let requestId;
            let responseId;
            try {
                const r = await requestOnce(build(hint), Math.min(timeoutMs, remaining), opts.signal);
                text = r.text;
                requestId = r.requestId;
                responseId = r.responseId;
            }
            catch (e) {
                if (!(e instanceof MgateError))
                    throw e;
                last = e;
                reasons.push(e.code);
                emit({ reason: e.code, ...(e.requestId ? { requestId: e.requestId } : {}) });
                e.attempts = n;
                if (!e.retryable || n === max)
                    throw e;
                if (e.retryAfterMs)
                    await sleep(Math.min(e.retryAfterMs, MAX_RETRY_WAIT_MS), opts.signal);
                continue;
            }
            const out = evaluate(text);
            if (out.ok) {
                emit({ ...(requestId ? { requestId } : {}) });
                return { value: out.value, text, attempts: n, ...(responseId ? { responseId } : {}) };
            }
            reasons.push(out.reason);
            emit({ reason: out.reason, ...(requestId ? { requestId } : {}) });
            hint = hintFor(out.reason, out.detail, kind, allowText);
        }
        const same = reasons.length > 0 && reasons.every((r) => r === reasons[0]);
        const code = same && isErrorCode(reasons[0]) ? reasons[0] : 'invalid_output';
        throw new MgateError(code, `m-Gate did not produce a usable answer after ${max} attempts (${[...new Set(reasons)].join(', ')}).`, { retryable: false, attempts: max, ...(last?.status ? { status: last.status } : {}) });
    }
    /** How the material of a json()/files() call is delivered (see DeliveryOptions): pasted (default), attached as a file, and/or into a continued thread. */
    function turnBuilder(messages, d, pasted, direct) {
        if (d.previous !== undefined) {
            if (typeof d.previous !== 'string' || !d.previous)
                throw new MgateError('bad_request', 'previous must be the responseId of an earlier result.');
            const request = lastRequest(messages);
            return (hint) => ({ text: direct(request, 'continued', hint), previous: d.previous });
        }
        const thread = d.thread === true;
        if (d.attach) {
            const material = renderAttachment(messages);
            if (material) {
                if (Buffer.byteLength(material, 'utf8') > MAX_ATTACHMENT_BYTES)
                    throw new MgateError('bad_request', 'The attached material is larger than 5 MiB.');
                const request = lastRequest(messages);
                return (hint) => ({ text: direct(request, 'attached', hint), file: material, ...(thread ? { thread: true } : {}) });
            }
        }
        if (thread) {
            const request = lastRequest(messages);
            return (hint) => ({ text: direct(request, 'none', hint), thread: true });
        }
        return (hint) => ({ text: pasted(hint) });
    }
    return {
        /** One plain chat call (roles are passed through); fresh thread, not streamed, no retries: the caller decides. */
        async chat(messages, opts = {}) {
            const t0 = Date.now();
            try {
                const r = await requestOnce(messages, timeoutMs, opts.signal);
                opts.onAttempt?.({ attempt: 1, maxAttempts: 1, ms: Date.now() - t0, requestId: r.requestId });
                return { text: r.text, requestId: r.requestId };
            }
            catch (e) {
                if (e instanceof MgateError) {
                    opts.onAttempt?.({ attempt: 1, maxAttempts: 1, ms: Date.now() - t0, reason: e.code, ...(e.requestId ? { requestId: e.requestId } : {}) });
                    e.attempts = 1;
                }
                throw e;
            }
        },
        /** One call that must return JSON satisfying `schema` (and `check`), retried with a corrective note. */
        async json(messages, opts) {
            const previous = (opts.rejectIdenticalTo ?? []).map((s) => s.trim());
            const build = turnBuilder(messages, opts, (hint) => jsonPrompt(messages, opts.schema, hint), (request, mode, hint) => jsonPromptDirect(request, opts.schema, mode, hint));
            const r = await attempts('json', opts, build, (text) => {
                if (previous.includes(text.trim()))
                    return { ok: false, reason: 'identical_to_previous' };
                const ex = extractJson(text);
                if (ex.status === 'truncated')
                    return { ok: false, reason: 'truncated' };
                if (ex.status === 'none')
                    return looksRefused(text) ? { ok: false, reason: 'refused' } : { ok: false, reason: 'invalid_output', detail: 'no JSON found' };
                const sc = checkSchema(opts.schema, ex.value);
                if (!sc.ok)
                    return { ok: false, reason: 'schema_failed', detail: sc.error };
                const problems = opts.check ? opts.check(sc.value) : [];
                if (problems.length)
                    return { ok: false, reason: 'check_failed', detail: problems.slice(0, 8).map((p) => `- ${p}`).join('\n') };
                return { ok: true, value: sc.value };
            });
            return { value: r.value, text: r.text, attempts: r.attempts, ...(r.responseId ? { responseId: r.responseId } : {}) };
        },
        /** One call that must return files in the `@@write_file` envelope; files that are COMPLETE survive a cut reply. */
        async files(messages, opts = {}) {
            const previous = new Set((opts.rejectIdenticalTo ?? []).map((s) => s.trim()));
            const allowText = opts.allowText === true;
            const build = turnBuilder(messages, opts, (hint) => filesPrompt(messages, hint, allowText), (request, mode, hint) => filesPromptDirect(request, mode, hint, allowText));
            const r = await attempts('files', opts, build, (text) => {
                const pe = parseEnvelope(text, opts.accept);
                if (!pe.hasEnvelope) {
                    if (looksRefused(text))
                        return { ok: false, reason: 'refused' };
                    if (allowText) {
                        if (/^[ \t]*@@(?:write_file|end)\b/m.test(text))
                            return { ok: false, reason: 'invalid_output', detail: 'a @@write_file header without a path, or a stray @@end' };
                        if (/@@(?:write_file|end)\b/.test(text))
                            return { ok: false, reason: 'refused' }; // a plain reply that talks ABOUT the protocol is a refusal, not an answer
                        return { ok: true, value: { files: [], rejected: [], truncated: false } }; // a plain-text answer: the caller reads `text`
                    }
                    return { ok: false, reason: 'invalid_output', detail: 'no @@write_file envelope found' };
                }
                if (pe.files.length === 0) {
                    if (pe.incomplete.length)
                        return { ok: false, reason: 'truncated' };
                    return { ok: false, reason: 'invalid_output', detail: `every path was refused (${pe.rejected.slice(0, 5).join(', ')}); use relative paths only` };
                }
                if (previous.size && pe.files.every((f) => previous.has(f.content.trim())))
                    return { ok: false, reason: 'identical_to_previous' };
                return { ok: true, value: { files: pe.files, rejected: pe.rejected, truncated: pe.incomplete.length > 0 } };
            }, allowText);
            return { ...r.value, text: parseEnvelope(r.text, opts.accept).text, attempts: r.attempts, ...(r.responseId ? { responseId: r.responseId } : {}) }; // `text` = what is OUTSIDE the envelopes
        },
    };
}
function isErrorCode(r) {
    return r !== undefined && r !== 'schema_failed' && r !== 'check_failed' && r !== 'identical_to_previous';
}
