const HEADER = /^@@write_file[ \t]+(\S.*?)[ \t]*$/;
const END = /^@@end[ \t]*$/;
const MAX_PATH = 300;
/** Untrusted path from a model: relative, no `..`, no absolute/drive/home forms, no backslashes or control characters. */
export function isSafeRelativePath(p) {
    if (!p || p.length > MAX_PATH)
        return false;
    if (/[\u0000-\u001f\u007f\\]/.test(p))
        return false;
    if (p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p))
        return false;
    const parts = p.split('/');
    return parts.every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}
function cleanPath(raw) {
    return raw.replace(/^[`'"]+|[`'"]+$/g, '').trim();
}
function stripFence(content) {
    const m = /^```[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/.exec(content.trim());
    return m ? m[1] : content;
}
export function parseEnvelope(text, accept) {
    const lines = (text ?? '').split(/\r?\n/);
    const out = { files: [], rejected: [], incomplete: [], text: '', hasEnvelope: false };
    const outside = [];
    let cur = null;
    const byPath = new Map();
    for (const line of lines) {
        if (cur === null) {
            const h = HEADER.exec(line);
            if (h) {
                out.hasEnvelope = true;
                cur = { path: cleanPath(h[1]), body: [] };
            }
            else
                outside.push(line);
            continue;
        }
        if (END.test(line)) {
            const path = cur.path;
            const content = stripFence(cur.body.join('\n'));
            cur = null;
            if (!isSafeRelativePath(path) || (accept && !accept(path))) {
                out.rejected.push(path);
                continue;
            }
            const prev = byPath.get(path);
            if (prev !== undefined)
                out.files[prev] = { path, content }; // same path twice: the last one wins
            else {
                byPath.set(path, out.files.length);
                out.files.push({ path, content });
            }
            continue;
        }
        const h = HEADER.exec(line);
        if (h) { // the model opened a new file without closing the previous one
            out.incomplete.push(cur.path);
            cur = { path: cleanPath(h[1]), body: [] };
            continue;
        }
        cur.body.push(line);
    }
    if (cur !== null)
        out.incomplete.push(cur.path);
    out.text = outside.join('\n').trim();
    return out;
}
