// The Chrome Native Messaging host of the Lawdie browser extension (co.lawdie.timecapture.native).
// Chrome starts it and speaks over stdin/stdout: each message is a 4-byte little-endian length and
// that many bytes of UTF-8 JSON. Nothing but replies is ever written to stdout. It only puts files
// in the inbox folder; the app (src/main/extensionInbox.ts) reads them, so it works whether or not
// the app is running. Messages: ping, shot (one JPEG of a page), segment (a closed browser sitting),
// purge. The same protocol is Program.cs (Windows) and native-host.py (Linux): change all three.
import Foundation

let maxMessage = 8_388_608
let maxJpeg = 4_194_304
let maxSegment = 65_536
let maxPurge = 500

func inboxURL() -> URL {
    if let given = ProcessInfo.processInfo.environment["LAWDIE_EXTENSION_INBOX"], !given.isEmpty {
        return URL(fileURLWithPath: given, isDirectory: true)
    }
    return FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Lawdie Time Capture/extension-inbox", isDirectory: true)
}

let inbox = inboxURL()

func ensureInbox() -> Bool {
    do {
        try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return true
    } catch {
        return false
    }
}

/// 4 to 64 of A-Z a-z 0-9 _ -: never a path.
func validID(_ value: Any?) -> String? {
    guard let s = value as? String else { return nil }
    let bytes = Array(s.utf8)
    guard bytes.count >= 4, bytes.count <= 64 else { return nil }
    for b in bytes {
        let ok = (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b == 95 || b == 45
        if !ok { return nil }
    }
    return s
}

func isBoolean(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }

/// A whole number of 13 digits (epoch milliseconds), never a boolean or a fraction.
func validTakenAt(_ value: Any?) -> Int64? {
    guard let n = value as? NSNumber, !isBoolean(n) else { return nil }
    let d = n.doubleValue
    guard d.isFinite, d >= 1_000_000_000_000, d <= 9_999_999_999_999, d == d.rounded() else { return nil }
    return n.int64Value
}

/// The bytes, empty at a clean end of input, nil when the input ended part way.
func readExact(_ count: Int) -> [UInt8]? {
    var buffer = [UInt8](repeating: 0, count: count)
    var got = 0
    while got < count {
        let n = buffer.withUnsafeMutableBytes { fread($0.baseAddress! + got, 1, count - got, stdin) }
        if n == 0 { break }
        got += n
    }
    if got == count { return buffer }
    return got == 0 ? [] : nil
}

func send(_ reply: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: reply) else { return }
    var length = UInt32(data.count).littleEndian
    withUnsafeBytes(of: &length) { _ = fwrite($0.baseAddress, 1, 4, stdout) }
    data.withUnsafeBytes { _ = fwrite($0.baseAddress, 1, data.count, stdout) }
    fflush(stdout)
}

func fail(_ message: String) -> [String: Any] { ["ok": false, "error": message] }

/// A temporary file in the inbox, then a rename: the app never sees half a file.
func writeAtomically(_ data: Data, name: String) -> Bool {
    guard ensureInbox() else { return false }
    let temp = inbox.appendingPathComponent(".tmp-\(UUID().uuidString)")
    let fd = open(temp.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
    if fd < 0 { return false }
    var ok = true
    data.withUnsafeBytes { raw in
        var offset = 0
        while offset < data.count {
            let n = write(fd, raw.baseAddress! + offset, data.count - offset)
            if n <= 0 { ok = false; break }
            offset += n
        }
    }
    close(fd)
    if ok { ok = rename(temp.path, inbox.appendingPathComponent(name).path) == 0 }
    if !ok { unlink(temp.path) }
    return ok
}

/// "shot-<id>-<13 digits>.jpg" of exactly this id (an id may itself contain "-").
func isShot(_ name: String, of id: String) -> Bool {
    let prefix = "shot-\(id)-"
    guard name.hasPrefix(prefix), name.hasSuffix(".jpg") else { return false }
    let stamp = name.dropFirst(prefix.count).dropLast(4).utf8
    return stamp.count == 13 && stamp.allSatisfy { $0 >= 48 && $0 <= 57 }
}

func purge(_ message: [String: Any]) -> [String: Any] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: inbox.path)) ?? []
    func remove(_ name: String) { unlink(inbox.appendingPathComponent(name).path) }
    if let all = message["all"] as? NSNumber, isBoolean(all), all.boolValue {
        for name in names where (name.hasPrefix("seg-") && name.hasSuffix(".json")) || (name.hasPrefix("shot-") && name.hasSuffix(".jpg")) {
            remove(name)
        }
        return ["ok": true]
    }
    guard let list = message["segIds"] as? [Any], list.count <= maxPurge else { return fail("purge needs all or up to \(maxPurge) segIds") }
    var ids: [String] = []
    for item in list {
        guard let id = validID(item) else { return fail("invalid segId") }
        ids.append(id)
    }
    for id in ids {
        remove("seg-\(id).json")
        for name in names where isShot(name, of: id) { remove(name) }
    }
    return ["ok": true]
}

func handle(_ message: [String: Any]) -> [String: Any] {
    switch message["type"] as? String {
    case "ping":
        return ["ok": true, "v": 1]
    case "shot":
        guard let id = validID(message["segId"]) else { return fail("invalid segId") }
        guard let takenAt = validTakenAt(message["takenAt"]) else { return fail("invalid takenAt") }
        guard let text = message["jpegBase64"] as? String, text.utf8.count <= (maxJpeg / 3 + 1) * 4,
              let jpeg = Data(base64Encoded: text), jpeg.count <= maxJpeg else { return fail("invalid jpegBase64") }
        guard jpeg.count >= 3, jpeg[jpeg.startIndex] == 0xFF, jpeg[jpeg.startIndex + 1] == 0xD8, jpeg[jpeg.startIndex + 2] == 0xFF else { return fail("not a JPEG") }
        return writeAtomically(jpeg, name: "shot-\(id)-\(takenAt).jpg") ? ["ok": true] : fail("could not write")
    case "segment":
        guard let segment = message["segment"] as? [String: Any], let id = validID(segment["id"]) else { return fail("invalid segment") }
        guard let raw = try? JSONSerialization.data(withJSONObject: segment), raw.count <= maxSegment else { return fail("segment too large") }
        return writeAtomically(raw, name: "seg-\(id).json") ? ["ok": true] : fail("could not write")
    case "purge":
        return purge(message)
    default:
        return fail("unknown type")
    }
}

while true {
    guard let header = readExact(4) else { exit(1) }
    if header.isEmpty { exit(0) }
    let length = Int(header[0]) | Int(header[1]) << 8 | Int(header[2]) << 16 | Int(header[3]) << 24
    if length == 0 || length > maxMessage { exit(1) }
    guard let body = readExact(length), body.count == length else { exit(1) }
    guard let message = (try? JSONSerialization.jsonObject(with: Data(body))) as? [String: Any] else {
        send(fail("invalid JSON"))
        continue
    }
    send(handle(message))
}
