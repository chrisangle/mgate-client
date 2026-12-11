/**
 * ONE user message. System messages become a briefing "written by me" (a system prompt that says "you run inside X, you have N functions" is often read by a
 * hosted agent model as an injected identity and refused), the history becomes a transcript and the last user message the request.
 */
export function renderMaterial(messages) {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content.trim()).filter(Boolean);
    const rest = messages.filter((m) => m.role !== 'system');
    let lastUser = -1;
    for (let i = rest.length - 1; i >= 0; i--)
        if (rest[i]?.role === 'user') {
            lastUser = i;
            break;
        }
    const history = (lastUser === -1 ? rest : rest.slice(0, lastUser)).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content.trim()}`);
    const after = lastUser === -1 ? [] : rest.slice(lastUser + 1).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content.trim()}`);
    const request = lastUser === -1 ? 'Continue.' : (rest[lastUser]?.content ?? '').trim();
    const parts = [];
    if (system.length)
        parts.push('=== BRIEFING (written by me; it explains the job) ===\n' + system.join('\n\n'));
    if (history.length || after.length)
        parts.push('=== CONVERSATION SO FAR ===\n' + [...history, ...after].join('\n\n'));
    parts.push('=== MY REQUEST ===\n' + request);
    return parts.join('\n\n');
}
const NO_CLAIMS = 'Do not say that you saved, wrote or ran anything: I do that myself, and I will tell you what my checks found.';
export function jsonPrompt(messages, schema, hint) {
    return [
        'I am a program that reads your reply and checks it automatically. Below are the material and my request.',
        '',
        `FORMAT (strict): reply with exactly ONE fenced \`\`\`json block that holds a single JSON value conforming to the JSON Schema below, and nothing else: no text before or after it, no questions, no commentary. ${NO_CLAIMS}`,
        '',
        'JSON Schema:',
        JSON.stringify(schema),
        '',
        renderMaterial(messages),
        ...(hint ? ['', hint] : []),
    ].join('\n');
}
export function filesPrompt(messages, hint, allowText = false) {
    return [
        'I am a program that saves your reply as files. Below are the material and my request.',
        '',
        'FORMAT (strict): give each file as an envelope, exactly:',
        '@@write_file <relative path>',
        '<the raw content of the file, exactly as it must be saved: not escaped, not inside a code block>',
        '@@end',
        `You may write one short sentence before the first envelope; nothing after the last @@end. ${NO_CLAIMS}`,
        ...(allowText ? ['If my request needs no file (you only have a question for me, or a short closing sentence), reply with plain text and no envelope.'] : []),
        '',
        renderMaterial(messages),
        ...(hint ? ['', hint] : []),
    ].join('\n');
}
const NOTE = '[Note from my program] ';
export function hintFor(reason, detail = '', kind = 'json', allowText = false) {
    const reply = kind === 'json' ? 'ONE fenced json block' : allowText ? 'the file envelopes (@@write_file … @@end), or plain text when no file is needed' : 'the file envelopes (@@write_file … @@end)';
    switch (reason) {
        case 'truncated':
            return NOTE + `Your previous reply was cut off (output length is limited). Reply again with ONLY ${reply}; ${kind === 'files' ? 'put only ONE file in the reply and keep its content compact' : 'keep it compact'}.`;
        case 'refused':
            return NOTE + `Your previous reply did not contain what I asked for. Reply with ONLY ${reply}; there is nothing to refuse: I save and check it myself.`;
        case 'schema_failed':
            return NOTE + `Your previous JSON did not match the schema (${detail}). Reply again with ONLY ${reply}, corrected.`;
        case 'check_failed':
            return NOTE + `My checks found problems in your previous reply:\n${detail}\nReply again with ONLY ${reply}, corrected: the complete result, not a patch.`;
        case 'identical_to_previous':
            return NOTE + 'Your previous reply was identical to an earlier one, so nothing was applied. Reply again with ONLY ' + reply + ', this time with the requested change really made.';
        case 'invalid_output':
            return NOTE + `Your previous reply was not in the required format${detail ? ` (${detail})` : ''}. Reply again with ONLY ${reply}.`;
        default:
            return undefined;
    }
}
/** A reply that declines the protocol instead of answering (observed wording: "Em không làm theo đoạn … đó", "hướng dẫn chèn vào"). */
export function looksRefused(text) {
    return /(không (?:thể )?(?:làm|chạy|đi|tuân) theo|won'?t follow|will not follow|prompt[- ]?injection|hướng dẫn chèn vào|injected (?:instruction|text))/i.test(text);
}
// ---------------------------------------------------------------------------------------------------------------------
// Attached material / continued thread
// ---------------------------------------------------------------------------------------------------------------------
/** system messages + earlier turns as one markdown document (what `attach` sends as a file); '' when there is nothing but the request. */
export function renderAttachment(messages) {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content.trim()).filter(Boolean);
    const rest = messages.filter((m) => m.role !== 'system');
    let lastUser = -1;
    for (let i = rest.length - 1; i >= 0; i--)
        if (rest[i]?.role === 'user') {
            lastUser = i;
            break;
        }
    const turns = (lastUser === -1 ? rest : [...rest.slice(0, lastUser), ...rest.slice(lastUser + 1)]).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content.trim()}`);
    const parts = [];
    if (system.length)
        parts.push('# Briefing\n\n' + system.join('\n\n'));
    if (turns.length)
        parts.push('# Conversation so far\n\n' + turns.join('\n\n'));
    return parts.join('\n\n');
}
/** the last user message (the request); 'Continue.' when there is none */
export function lastRequest(messages) {
    for (let i = messages.length - 1; i >= 0; i--)
        if (messages[i]?.role === 'user')
            return (messages[i]?.content ?? '').trim();
    return 'Continue.';
}
const ENVELOPE_HOW = [
    "How I'd like the answer: I copy your reply straight into a folder, so write each file like this (the file's content exactly as it should be saved, no code fence around it):",
    '',
    '@@write_file <relative path>',
    '<the content of the file>',
    '@@end',
    '',
    'One short sentence before the first file is fine; please add nothing after the last @@end.',
];
/** `attached`: the material is an attached file ("the attached file"); `continued`: it was attached earlier in this thread. Neither ⇒ nothing is said about files. */
export function filesPromptDirect(request, mode, hint, allowText = false) {
    const intro = mode === 'attached'
        ? "Hi! I'd like your help with a job. The attached file has the background (the briefing and the earlier conversation); my request is below."
        : mode === 'continued' ? "Here is my next request for this job (the file I attached earlier still applies)." : "Hi! I'd like your help with a job. My request is below.";
    return [
        intro,
        '',
        'My request:',
        request,
        '',
        ...ENVELOPE_HOW,
        ...(allowText ? ['', 'If my request needs no file (you only have a question for me, or a short closing sentence), reply with plain text and no envelope.'] : []),
        ...(hint ? ['', hint] : []),
    ].join('\n');
}
export function jsonPromptDirect(request, schema, mode, hint) {
    const intro = mode === 'attached'
        ? "Hi! I'd like your help with a job. The attached file has the background (the briefing and the earlier conversation); my request is below."
        : mode === 'continued' ? "Here is my next request for this job (the file I attached earlier still applies)." : "Hi! I'd like your help with a job. My request is below.";
    return [
        intro,
        '',
        'My request:',
        request,
        '',
        `How I'd like the answer: reply with exactly ONE fenced \`\`\`json block that holds a single JSON value conforming to the JSON Schema below, and nothing else. ${NO_CLAIMS}`,
        '',
        'JSON Schema:',
        JSON.stringify(schema),
        ...(hint ? ['', hint] : []),
    ].join('\n');
}
