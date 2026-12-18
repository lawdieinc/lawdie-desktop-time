/* The first sheet of an .xlsx file as rows of text cells: enough for a time-system export
   (shared strings, inline strings and numbers). An .xlsx is a zip of XML; Node's zlib
   inflates it, so no spreadsheet library ships with the app. */

import { inflateRawSync } from "node:zlib";

/* Limits on what one archive may cost. The file is whatever the person was sent, so every
   length and offset in it is a claim, checked against the bytes actually there, and nothing
   inflates past a fixed size: a few kilobytes of zip can otherwise expand to gigabytes in
   the app's main process. The sizes are far above any time-system export or Word document. */
export const ZIP_LIMITS = { file: 64 * 1024 * 1024, entry: 128 * 1024 * 1024, total: 256 * 1024 * 1024, entries: 5000 };

const tooBig = (): Error => new Error("This file is too large to read.");
const broken = (): Error => new Error("This file is damaged or is not the kind of file it says it is.");

/* The entries of a zip, inflated. `want` names the entries the caller will read; the rest
   are never inflated. */
export function unzip(buf: Buffer, want?: (name: string) => boolean, limits = ZIP_LIMITS): Map<string, Buffer> {
    if (buf.length > limits.file) throw tooBig();
    const files = new Map<string, Buffer>();
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error("This is not an .xlsx file.");
    if (eocd + 22 > buf.length) throw broken();
    const count = buf.readUInt16LE(eocd + 10);
    if (count > limits.entries) throw tooBig();
    let off = buf.readUInt32LE(eocd + 16);
    let total = 0;
    for (let i = 0; i < count; i++) {
        if (off + 46 > buf.length) throw broken();
        if (buf.readUInt32LE(off) !== 0x02014b50) break;
        const method = buf.readUInt16LE(off + 10), size = buf.readUInt32LE(off + 20);
        const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32);
        const local = buf.readUInt32LE(off + 42);
        if (off + 46 + nameLen > buf.length) throw broken();
        const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
        off += 46 + nameLen + extraLen + commentLen;
        if (want && !want(name)) continue;
        if (local + 30 > buf.length) throw broken();
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        if (start + size > buf.length) throw broken();
        const data = buf.subarray(start, start + size);
        const room = Math.min(limits.entry, limits.total - total);
        let out: Buffer;
        if (method === 8) {
            try { out = inflateRawSync(data, { maxOutputLength: Math.max(room, 1) }); }
            catch (err) { throw (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? tooBig() : broken(); }
        } else if (method === 0) out = Buffer.from(data);
        else throw broken();
        if (out.length > room) throw tooBig();
        total += out.length;
        files.set(name, out);
    }
    return files;
}

const unescape = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
const texts = (xml: string): string => [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join("");
const column = (ref: string): number => [...(ref.match(/^[A-Z]+/)?.[0] ?? "A")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export function readXlsx(buf: Buffer): string[][] {
    const files = unzip(buf, (name) => name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
    const shared = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
    const sheetName = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
    if (!sheetName) throw new Error("The workbook has no sheet.");
    const sheet = files.get(sheetName)!.toString("utf8");
    const rows: string[][] = [];
    for (const r of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const row: string[] = [];
        for (const c of r[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const attrs = c[1], body = c[2] ?? "";
            const idx = column(attrs.match(/r="([A-Z]+)\d+"/)?.[1] ?? String.fromCharCode(65 + row.length));
            const type = attrs.match(/t="(\w+)"/)?.[1];
            const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
            row[idx] = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? texts(body) : unescape(v ?? "");
        }
        rows.push(Array.from(row, (x) => x ?? ""));
    }
    return rows;
}
