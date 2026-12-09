// The Chrome Native Messaging host of the Lawdie browser extension (co.lawdie.timecapture.native), for Windows.
// Chrome starts it and speaks over stdin/stdout: each message is a 4-byte little-endian length and that many
// bytes of UTF-8 JSON. Nothing but replies is ever written to stdout. It only puts files in the inbox folder;
// the app (src/main/extensionInbox.ts) reads them. The same protocol is main.swift (macOS) and native-host.py
// (Linux): change all three.
//
// .NET Framework 4.x, which every supported Windows has, and the C# 5 compiler that ships with it
// (scripts/build-screen-text.mjs: csc.exe /r:System.Web.Extensions.dll), so nothing newer than C# 5 here.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class Program
{
    private const int MaxMessage = 8388608;
    private const int MaxJpeg = 4194304;
    private const int MaxSegment = 65536;
    private const int MaxPurge = 500;

    private static readonly Regex Id = new Regex("\\A[A-Za-z0-9_-]{4,64}\\z");
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    private static string inbox;

    private static string InboxPath()
    {
        string given = Environment.GetEnvironmentVariable("LAWDIE_EXTENSION_INBOX");
        if (!string.IsNullOrEmpty(given)) return given;
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Lawdie Time Capture", "extension-inbox");
    }

    private static JavaScriptSerializer Json()
    {
        JavaScriptSerializer json = new JavaScriptSerializer();
        json.MaxJsonLength = int.MaxValue;
        return json;
    }

    private static string ValidId(object value)
    {
        string s = value as string;
        return s != null && Id.IsMatch(s) ? s : null;
    }

    /// A whole number of 13 digits (epoch milliseconds), never a boolean or a fraction. 0 when invalid.
    private static long ValidTakenAt(object value)
    {
        if (value == null || value is bool || value is string) return 0;
        decimal d;
        try { d = Convert.ToDecimal(value); } catch (Exception) { return 0; }
        if (d != Math.Floor(d) || d < 1000000000000m || d > 9999999999999m) return 0;
        return (long)d;
    }

    /// The bytes, empty at a clean end of input, null when the input ended part way.
    private static byte[] ReadExact(Stream input, int count)
    {
        byte[] buffer = new byte[count];
        int got = 0;
        while (got < count)
        {
            int n = input.Read(buffer, got, count - got);
            if (n <= 0) break;
            got += n;
        }
        if (got == count) return buffer;
        return got == 0 ? new byte[0] : null;
    }

    private static void Send(Stream output, Dictionary<string, object> reply)
    {
        byte[] data = Utf8.GetBytes(Json().Serialize(reply));
        byte[] length = new byte[4];
        length[0] = (byte)(data.Length & 0xFF);
        length[1] = (byte)((data.Length >> 8) & 0xFF);
        length[2] = (byte)((data.Length >> 16) & 0xFF);
        length[3] = (byte)((data.Length >> 24) & 0xFF);
        output.Write(length, 0, 4);
        output.Write(data, 0, data.Length);
        output.Flush();
    }

    private static Dictionary<string, object> Ok()
    {
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["ok"] = true;
        return reply;
    }

    private static Dictionary<string, object> Fail(string message)
    {
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["ok"] = false;
        reply["error"] = message;
        return reply;
    }

    private static object Get(Dictionary<string, object> message, string key)
    {
        object value;
        return message.TryGetValue(key, out value) ? value : null;
    }

    /// A temporary file in the inbox, then a rename: the app never sees half a file.
    private static bool WriteAtomically(byte[] data, string name)
    {
        string temp = null;
        try
        {
            Directory.CreateDirectory(inbox);
            temp = Path.Combine(inbox, ".tmp-" + Guid.NewGuid().ToString("N"));
            using (FileStream f = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                f.Write(data, 0, data.Length);
            }
            string target = Path.Combine(inbox, name);
            if (File.Exists(target)) File.Delete(target);
            File.Move(temp, target);
            return true;
        }
        catch (Exception)
        {
            if (temp != null) { try { File.Delete(temp); } catch (Exception) { } }
            return false;
        }
    }

    private static void Remove(string name)
    {
        try { File.Delete(Path.Combine(inbox, name)); } catch (Exception) { }
    }

    private static List<string> Names()
    {
        List<string> names = new List<string>();
        try
        {
            foreach (string path in Directory.GetFiles(inbox)) names.Add(Path.GetFileName(path));
        }
        catch (Exception) { }
        return names;
    }

    private static Dictionary<string, object> Purge(Dictionary<string, object> message)
    {
        List<string> names = Names();
        object all = Get(message, "all");
        if (all is bool && (bool)all)
        {
            foreach (string name in names)
            {
                bool seg = name.StartsWith("seg-", StringComparison.Ordinal) && name.EndsWith(".json", StringComparison.Ordinal);
                bool shot = name.StartsWith("shot-", StringComparison.Ordinal) && name.EndsWith(".jpg", StringComparison.Ordinal);
                if (seg || shot) Remove(name);
            }
            return Ok();
        }
        IList list = Get(message, "segIds") as IList;
        if (list == null || Get(message, "segIds") is string || list.Count > MaxPurge) return Fail("purge needs all or up to " + MaxPurge + " segIds");
        List<string> ids = new List<string>();
        foreach (object item in list)
        {
            string id = ValidId(item);
            if (id == null) return Fail("invalid segId");
            ids.Add(id);
        }
        foreach (string id in ids)
        {
            Remove("seg-" + id + ".json");
            // Exactly this id: an id may itself contain "-".
            Regex shot = new Regex("\\Ashot-" + Regex.Escape(id) + "-[0-9]{13}\\.jpg\\z");
            foreach (string name in names) if (shot.IsMatch(name)) Remove(name);
        }
        return Ok();
    }

    private static Dictionary<string, object> Handle(Dictionary<string, object> message)
    {
        string type = Get(message, "type") as string;
        if (type == "ping")
        {
            Dictionary<string, object> reply = Ok();
            reply["v"] = 1;
            return reply;
        }
        if (type == "shot")
        {
            string id = ValidId(Get(message, "segId"));
            if (id == null) return Fail("invalid segId");
            long takenAt = ValidTakenAt(Get(message, "takenAt"));
            if (takenAt == 0) return Fail("invalid takenAt");
            string text = Get(message, "jpegBase64") as string;
            if (text == null || text.Length > (MaxJpeg / 3 + 1) * 4) return Fail("invalid jpegBase64");
            byte[] jpeg;
            try { jpeg = Convert.FromBase64String(text); } catch (FormatException) { return Fail("invalid jpegBase64"); }
            if (jpeg.Length > MaxJpeg) return Fail("invalid jpegBase64");
            if (jpeg.Length < 3 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 || jpeg[2] != 0xFF) return Fail("not a JPEG");
            return WriteAtomically(jpeg, "shot-" + id + "-" + takenAt + ".jpg") ? Ok() : Fail("could not write");
        }
        if (type == "segment")
        {
            Dictionary<string, object> segment = Get(message, "segment") as Dictionary<string, object>;
            string id = segment == null ? null : ValidId(Get(segment, "id"));
            if (id == null) return Fail("invalid segment");
            byte[] raw = Utf8.GetBytes(Json().Serialize(segment));
            if (raw.Length > MaxSegment) return Fail("segment too large");
            return WriteAtomically(raw, "seg-" + id + ".json") ? Ok() : Fail("could not write");
        }
        if (type == "purge") return Purge(message);
        return Fail("unknown type");
    }

    private static int Main()
    {
        inbox = InboxPath();
        Stream input = Console.OpenStandardInput();
        Stream output = Console.OpenStandardOutput();
        while (true)
        {
            byte[] header = ReadExact(input, 4);
            if (header == null) return 1;
            if (header.Length == 0) return 0;
            long length = (long)header[0] | ((long)header[1] << 8) | ((long)header[2] << 16) | ((long)header[3] << 24);
            if (length == 0 || length > MaxMessage) return 1;
            byte[] body = ReadExact(input, (int)length);
            if (body == null || body.Length != (int)length) return 1;
            Dictionary<string, object> message = null;
            try { message = Json().DeserializeObject(Utf8.GetString(body)) as Dictionary<string, object>; }
            catch (Exception) { message = null; }
            if (message == null) { Send(output, Fail("invalid JSON")); continue; }
            Dictionary<string, object> reply;
            try { reply = Handle(message); }
            catch (Exception) { reply = Fail("failed"); }
            Send(output, reply);
        }
    }
}
