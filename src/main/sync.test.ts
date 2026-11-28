import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeStorage } from "electron";
import { TokenFile } from "./sync";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: vi.fn(() => true), decryptString: vi.fn(), encryptString: vi.fn() } }));

let file: string;
beforeEach(() => {
    file = join(mkdtempSync(join(tmpdir(), "token-")), "kiwi-token.bin");
    writeFileSync(file, "v10ciphertext");
});

describe("TokenFile.load", () => {
    it("returns a token that decrypts to text", () => {
        vi.mocked(safeStorage.decryptString).mockReturnValue("ldt_AbC-12_xyz");
        expect(new TokenFile(file).load()).toBe("ldt_AbC-12_xyz");
    });

    // 0.18.7 on macOS, just after launch: decrypted with the wrong key, the token came back as garbage and went out as
    // an Authorization header ("Cannot convert argument to a ByteString … index 12 … 65533"); minutes later it was right.
    it("treats a garbled decryption as not read yet", () => {
        vi.mocked(safeStorage.decryptString).mockReturnValue("ldt_X�\u0003garbage");
        expect(new TokenFile(file).load()).toBeNull();
    });

    it("returns null when decryption fails or there is no file", () => {
        vi.mocked(safeStorage.decryptString).mockImplementation(() => { throw new Error("Error while decrypting"); });
        expect(new TokenFile(file).load()).toBeNull();
        expect(new TokenFile(join(tmpdir(), "missing-token.bin")).load()).toBeNull();
    });
});
