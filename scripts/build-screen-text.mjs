// Builds the helpers into resources/bin. macOS, each one binary for Apple silicon and Intel: screen-text, the
// accessibility reader (native/screen-text), mic-users, which says who is recording (native/mic-users, for
// calls), and native-host, the browser extension's Chrome Native Messaging host (native/native-host). Windows:
// native-host.exe from Program.cs, by the C# compiler that ships with .NET Framework 4 (the rest asks through
// PowerShell and the registry, nothing to build). Linux: native-host is the Python script, copied. A no-op for
// a binary newer than its source, unless --force.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";

const force = process.argv[2] === "--force";
const fresh = (out, src) => !force && existsSync(out) && statSync(out).mtimeMs > statSync(src).mtimeMs;
mkdirSync("resources/bin", { recursive: true });

if (process.platform === "darwin") {
    for (const name of ["screen-text", "mic-users", "native-host"]) {
        const src = `native/${name}/main.swift`, out = `resources/bin/${name}`;
        if (fresh(out, src)) continue;
        const parts = ["arm64", "x86_64"].map((arch) => {
            const part = `resources/bin/${name}-${arch}`;
            execFileSync("swiftc", ["-O", "-target", `${arch}-apple-macos11`, src, "-o", part], { stdio: "inherit" });
            return part;
        });
        execFileSync("lipo", ["-create", ...parts, "-output", out], { stdio: "inherit" });
        for (const p of parts) rmSync(p);
        console.log(`built ${out}`);
    }
} else if (process.platform === "win32") {
    const src = "native/native-host/Program.cs", out = "resources/bin/native-host.exe";
    if (!fresh(out, src)) {
        const csc = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
        execFileSync(csc, ["/nologo", "/optimize+", "/target:exe", "/platform:anycpu", "/r:System.Web.Extensions.dll", `/out:${out.replaceAll("/", "\\")}`, src.replaceAll("/", "\\")], { stdio: "inherit" });
        console.log(`built ${out}`);
    }
} else if (process.platform === "linux") {
    const src = "native/native-host/native-host.py", out = "resources/bin/native-host";
    if (!fresh(out, src)) {
        copyFileSync(src, out);
        chmodSync(out, 0o755);
        console.log(`built ${out}`);
    }
}
