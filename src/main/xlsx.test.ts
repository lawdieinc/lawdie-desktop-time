import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readXlsx, unzip, ZIP_LIMITS } from "./xlsx";

/* A zip built by hand, so a test can also write lengths and offsets that are not true. */
type Entry = { name: string; data: Buffer; stored?: boolean; method?: number; claimSize?: number; claimLocal?: number };
function zip(entries: Entry[], opts: { count?: number } = {}): Buffer {
    const locals: Buffer[] = [], central: Buffer[] = [];
    let at = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name), body = e.stored ? e.data : deflateRawSync(e.data);
        const method = e.method ?? (e.stored ? 0 : 8);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(e.claimSize ?? body.length, 20); ch.writeUInt32LE(e.data.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(e.claimLocal ?? at, 42);
        locals.push(lh, name, body); central.push(ch, name);
        at += 30 + name.length + body.length;
    }
    const cd = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(opts.count ?? entries.length, 8); end.writeUInt16LE(opts.count ?? entries.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
    return Buffer.concat([...locals, cd, end]);
}
const sheet = (rows: string[][]): Buffer => Buffer.from(`<worksheet><sheetData>${rows.map((r, i) =>
    `<row r="${i + 1}">${r.map((v, c) => `<c r="${String.fromCharCode(65 + c)}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`);
const small = { ...ZIP_LIMITS, entry: 10_000, total: 15_000, entries: 4 };

describe("readXlsx", () => {
    it("reads the first sheet's rows", () => {
        const buf = zip([{ name: "xl/worksheets/sheet1.xml", data: sheet([["Date", "Hours"], ["12/1", "1.5"]]) }]);
        expect(readXlsx(buf)).toEqual([["Date", "Hours"], ["12/1", "1.5"]]);
    });
    it("reads shared strings and stored (uncompressed) entries", () => {
        const shared = Buffer.from("<sst><si><t>Harmon</t></si><si><t>Call &amp; notes</t></si></sst>");
        const data = Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1"><v>0.4</v></c></row></sheetData></worksheet>');
        expect(readXlsx(zip([{ name: "xl/sharedStrings.xml", data: shared, stored: true }, { name: "xl/worksheets/sheet1.xml", data }]))).toEqual([["Harmon", "Call & notes", "0.4"]]);
    });
    it("never inflates an entry it does not read", () => {
        const bomb = { name: "xl/media/image1.bin", data: Buffer.alloc(50_000, 0x20) };
        const buf = zip([bomb, { name: "xl/worksheets/sheet1.xml", data: sheet([["a"]]) }]);
        expect([...unzip(buf, (n) => n.startsWith("xl/worksheets/"), small).keys()]).toEqual(["xl/worksheets/sheet1.xml"]);
        expect(readXlsx(buf)).toEqual([["a"]]);
    });
    it("is not an .xlsx without a zip directory", () => {
        expect(() => readXlsx(Buffer.from("Date,Hours\n12/1,1.5\n"))).toThrow("This is not an .xlsx file.");
    });
});

describe("unzip limits", () => {
    it("stops an entry that inflates past the entry limit", () => {
        const buf = zip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(200_000, 0x20) }]);
        expect(buf.length).toBeLessThan(2_000);
        expect(() => unzip(buf, undefined, small)).toThrow("too large");
    });
    it("stops entries that together pass the total limit", () => {
        const part = (n: number): Entry => ({ name: `xl/worksheets/sheet${n}.xml`, data: Buffer.alloc(8_000, 0x20) });
        expect(unzip(zip([part(1)]), undefined, small).size).toBe(1);
        expect(() => unzip(zip([part(1), part(2)]), undefined, small)).toThrow("too large");
    });
    it("applies the same limits to stored entries", () => {
        expect(() => unzip(zip([{ name: "a", data: Buffer.alloc(12_000, 0x20), stored: true }]), undefined, small)).toThrow("too large");
    });
    it("refuses more entries than the limit, and a file over the file limit", () => {
        const many = Array.from({ length: 5 }, (_, n) => ({ name: `f${n}`, data: Buffer.from("x") }));
        expect(() => unzip(zip(many), undefined, small)).toThrow("too large");
        expect(() => unzip(zip([{ name: "a", data: Buffer.from("x") }]), undefined, { ...small, file: 10 })).toThrow("too large");
    });
    it("refuses lengths and offsets that point outside the file", () => {
        const one = { name: "xl/worksheets/sheet1.xml", data: sheet([["a"]]) };
        expect(() => unzip(zip([{ ...one, claimSize: 0xffffffff }]))).toThrow("damaged");
        expect(() => unzip(zip([{ ...one, claimLocal: 0xfffffff0 }]))).toThrow("damaged");
        expect(() => unzip(zip([one]).subarray(0, 40))).toThrow();
        const cut = zip([one]); cut.writeUInt32LE(cut.length + 5, cut.length - 6);
        expect(() => unzip(cut)).toThrow("damaged");
    });
    it("refuses a compression method it does not read, and corrupt data", () => {
        expect(() => unzip(zip([{ name: "a", data: Buffer.from("x"), stored: true, method: 12 }]))).toThrow("damaged");
        const bad = zip([{ name: "a", data: Buffer.alloc(500, 0x41) }]); bad.fill(0xff, 31, 36);
        expect(() => unzip(bad)).toThrow("damaged");
    });
    it("reads an ordinary archive under the shipped limits", () => {
        const files = unzip(zip([{ name: "word/document.xml", data: Buffer.from("<w:t>hi</w:t>") }]));
        expect(files.get("word/document.xml")!.toString()).toBe("<w:t>hi</w:t>");
    });
});
