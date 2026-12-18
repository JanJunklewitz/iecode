using System.Text;
using System.Text.RegularExpressions;
using IECode.Core.Projects;

namespace IECode.Core.St;

/// <summary>An XML element with its offsets in the source text.</summary>
public sealed class XNode
{
    public required string Name { get; init; }
    public Dictionary<string, string> Attrs { get; } = [];
    public int Start { get; init; }
    /// <summary>After the closing '&gt;' of the element.</summary>
    public int End { get; set; }
    public int InnerStart { get; init; }
    public int InnerEnd { get; set; }
    public List<XNode> Children { get; } = [];
    public List<(int Start, int End, string Text)> CData { get; } = [];

    public XNode? Child(string name) => Children.FirstOrDefault(c => c.Name == name);
    /// <summary>The CDATA payload; null when there is none.</summary>
    public string? CDataText => CData.Count == 0 ? null : string.Concat(CData.Select(c => c.Text));
}

/// <summary>The text is no well-formed XML.</summary>
public sealed class XmlScanException(string message, int at) : Exception(message) { public int At { get; } = at; }

/// <summary>
/// Minimal, offset-preserving XML scanner for TwinCAT PLC object files: edits are spliced into the original text, so everything
/// else stays byte-identical. Port of <c>extension/src/xml.ts</c>: keep both in step.
/// </summary>
public static partial class XmlScanner
{
    [GeneratedRegex(@"^([^\s/>]+)")]
    private static partial Regex ElementName();
    [GeneratedRegex(@"([^\s=]+)\s*=\s*""([^""]*)""")]
    private static partial Regex Attribute();
    [GeneratedRegex(@"&#(x?)([0-9a-f]+);", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CharRef();

    public static XNode Parse(string src)
    {
        var root = new XNode { Name = "#root", Start = 0, End = src.Length, InnerStart = 0, InnerEnd = src.Length };
        var stack = new Stack<XNode>([root]);
        bool At(string s, int k) => string.CompareOrdinal(src, k, s, 0, s.Length) == 0;
        int Find(string s, int from, string what, int at) =>
            from <= src.Length && src.IndexOf(s, from, StringComparison.Ordinal) is >= 0 and var k ? k : throw new XmlScanException($"Unterminated {what} at {at}", at);
        for (var i = 0; i < src.Length;)
        {
            var lt = src.IndexOf('<', i);
            if (lt < 0) break;
            if (At("<![CDATA[", lt))
            {
                var close = Find("]]>", lt + 9, "CDATA", lt);
                stack.Peek().CData.Add((lt, close + 3, src[(lt + 9)..close]));
                i = close + 3;
            }
            else if (At("<!--", lt)) i = Find("-->", lt + 4, "comment", lt) + 3;
            else if (At("<?", lt) || At("<!", lt)) i = Find(">", lt, "declaration", lt) + 1;
            else if (At("</", lt))
            {
                var close = Find(">", lt, "closing tag", lt);
                var name = src[(lt + 2)..close].Trim();
                var node = stack.Pop();
                if (stack.Count == 0 || node.Name != name) throw new XmlScanException($"Mismatched </{name}> at {lt}", lt);
                node.InnerEnd = lt;
                node.End = close + 1;
                i = close + 1;
            }
            else
            {
                var close = TagEnd(src, lt);
                var selfClosing = src[close - 1] == '/';
                var body = src[(lt + 1)..(selfClosing ? close - 1 : close)];
                var m = ElementName().Match(body);
                if (!m.Success) throw new XmlScanException($"Unexpected '<' at {lt}", lt);
                var node = new XNode { Name = m.Value, Start = lt, End = close + 1, InnerStart = close + 1, InnerEnd = close + 1 };
                foreach (Match a in Attribute().Matches(body[m.Length..])) node.Attrs[a.Groups[1].Value] = Unescape(a.Groups[2].Value);
                stack.Peek().Children.Add(node);
                if (!selfClosing) stack.Push(node);
                i = close + 1;
            }
        }
        if (stack.Count != 1) throw new XmlScanException($"Unclosed <{stack.Peek().Name}>", 0);
        return root;
    }

    private static int TagEnd(string src, int from)
    {
        var quoted = false;
        for (var j = from; j < src.Length; j++)
        {
            if (src[j] == '"') quoted = !quoted;
            else if (src[j] == '>' && !quoted) return j;
        }
        throw new XmlScanException($"Unterminated tag at {from}", from);
    }

    private static string Unescape(string s)
    {
        if (!s.Contains('&')) return s;
        s = s.Replace("&quot;", "\"").Replace("&lt;", "<").Replace("&gt;", ">").Replace("&apos;", "'");
        s = CharRef().Replace(s, m =>
        {
            try { return char.ConvertFromUtf32(Convert.ToInt32(m.Groups[2].Value, m.Groups[1].Length > 0 ? 16 : 10)); }
            catch (Exception e) when (e is FormatException or OverflowException or ArgumentException) { return m.Value; }
        });
        return s.Replace("&amp;", "&");
    }
}

/// <summary>One declaration or implementation of an object.</summary>
/// <param name="Kind">MAIN, METHOD, PROPERTY, GET, SET, ACTION or TRANSITION.</param>
/// <param name="Text">The code with LF line ends.</param>
/// <param name="St">False: the body is no ST (CFC, LD …).</param>
/// <param name="Node">The element that holds the code.</param>
/// <param name="LineIds">Name of the matching <c>LineIds</c> entry.</param>
public sealed record TcPart(string Kind, string Name, bool Decl, string Text, bool St, XNode Node, string LineIds)
{
    public string Title => $"{(Kind == "MAIN" ? "main" : $"{Kind.ToLowerInvariant()} {Name}")} {(Decl ? "declaration" : "implementation")}";
}

/// <summary>The XML structure (not just ST code) has git conflict markers.</summary>
public sealed class XmlConflictException() : Exception("unresolved merge conflict in the XML structure");

/// <summary>A TwinCAT PLC object file (.TcPOU, .TcDUT, .TcGVL, .TcIO). Same rules as <c>decode</c> and <c>encode</c> in <c>extension/src/model.ts</c>.</summary>
public sealed class TcObjectFile
{
    public static readonly string[] Extensions = [".TcPOU", ".TcDUT", ".TcGVL", ".TcIO"];
    public static bool IsObjectFile(string path) => Extensions.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase);
    /// <summary>TwinCAT object protection: the content is binary.</summary>
    public static bool IsEncrypted(string text) => text.StartsWith("TcEncryptedFile", StringComparison.Ordinal);

    private static readonly Dictionary<string, string> Kinds = new()
    {
        ["Method"] = "METHOD", ["Property"] = "PROPERTY", ["Get"] = "GET", ["Set"] = "SET", ["Action"] = "ACTION", ["Transition"] = "TRANSITION",
    };

    /// <summary>The XML text, without BOM.</summary>
    public string Xml { get; }
    public IReadOnlyList<TcPart> Parts { get; }
    private readonly XNode _main;

    private TcObjectFile(string xml, XNode main, List<TcPart> parts) => (Xml, _main, Parts) = (xml, main, parts);

    /// <summary>Parses the XML; conflict markers in ST code and in LineIds are accepted, elsewhere they throw.</summary>
    /// <exception cref="XmlConflictException" />
    /// <exception cref="XmlScanException" />
    public static XNode ParseXml(string xml)
    {
        XNode root;
        try { root = XmlScanner.Parse(xml); }
        catch (XmlScanException) when (StFormatter.ConflictRx().IsMatch(xml)) { throw new XmlConflictException(); }
        var markers = StFormatter.ConflictRx().Matches(xml);
        if (markers.Count > 0)
        {
            var tolerated = new List<(int Start, int End)>();
            void Walk(XNode n)
            {
                tolerated.AddRange(n.CData.Select(c => (c.Start, c.End)));
                // line mapping only: a conflicted LineIds is dropped when the file is written, TwinCAT creates it again
                if (n.Name == "LineIds") tolerated.Add((n.InnerStart, n.InnerEnd)); else n.Children.ForEach(Walk);
            }
            Walk(root);
            if (markers.Any(m => !tolerated.Any(r => m.Index >= r.Start && m.Index < r.End))) throw new XmlConflictException();
        }
        return root;
    }

    /// <summary>The object element (POU, DUT, GVL, Itf), or null for other files.</summary>
    public static XNode? MainOf(XNode root) => root.Child("TcPlcObject")?.Children.FirstOrDefault(c => c.Name is "POU" or "DUT" or "GVL" or "Itf");

    /// <summary>Reads the sections of an object; null when the file holds no PLC object.</summary>
    public static TcObjectFile? Parse(string xml)
    {
        if (MainOf(ParseXml(xml)) is not { } main) return null;
        var parts = new List<TcPart>();
        var mainName = main.Attrs.GetValueOrDefault("Name", "");
        void Add(string kind, string name, XNode node, string lineIds)
        {
            TcPart Part(XNode n, bool decl, bool st) => new(kind, name, decl, (n.CDataText ?? "").Replace("\r\n", "\n"), st, n, lineIds);
            if (node.Child("Declaration") is { } decl) parts.Add(Part(decl, true, true));
            if (node.Child("Implementation") is { } impl) parts.Add(impl.Child("ST") is { } st ? Part(st, false, true) : Part(impl, false, false));
        }
        Add("MAIN", "", main, mainName);
        foreach (var c in main.Children)
        {
            if (!Kinds.TryGetValue(c.Name, out var kind) || kind is "GET" or "SET") continue;
            var name = c.Attrs.GetValueOrDefault("Name", "");
            Add(kind, name, c, $"{mainName}.{name}");
            if (kind != "PROPERTY") continue;
            foreach (var acc in c.Children.Where(x => x.Name is "Get" or "Set")) Add(Kinds[acc.Name], name, acc, $"{mainName}.{name}.{acc.Name}");
        }
        return new TcObjectFile(xml, main, parts);
    }

    /// <summary>1-based line and column in the file of a 0-based position in a part.</summary>
    public (int Line, int Column) PositionOf(TcPart part, int line, int col)
    {
        var start = part.Node.CData.Count > 0 ? part.Node.CData[0].Start + 9 : part.Node.InnerStart;
        var at = LineOf(Xml, start);
        return (at.Line + line, line == 0 ? at.Column + col : col + 1);
    }

    /// <summary>1-based line and column of an offset.</summary>
    public static (int Line, int Column) LineOf(string text, int offset)
    {
        offset = Math.Clamp(offset, 0, text.Length);
        var before = text.AsSpan(0, offset);
        return (before.Count('\n') + 1, offset - (before.LastIndexOf('\n') + 1) + 1);
    }

    /// <summary>The XML with new code for some parts; the line mapping of a changed implementation is dropped (TwinCAT creates it again).</summary>
    public string With(IReadOnlyList<(TcPart Part, string Text)> changes)
    {
        if (changes.Count == 0) return Xml;
        var eol = Xml.Contains("\r\n") ? "\r\n" : "\n";
        var edits = new List<(int Start, int End, string Text)>();
        var removed = new HashSet<XNode>();
        void Remove(XNode n)
        {
            if (!removed.Add(n)) return;
            var start = n.Start == 0 ? 0 : Xml.LastIndexOf('\n', n.Start - 1) + 1;
            edits.Add((start, n.End + (string.CompareOrdinal(Xml, n.End, eol, 0, eol.Length) == 0 ? eol.Length : 0), ""));
        }
        foreach (var (part, text) in changes)
        {
            edits.Add((part.Node.InnerStart, part.Node.InnerEnd, "<![CDATA[" + text.Replace("\n", eol).Replace("]]>", "]]]]><![CDATA[>") + "]]>"));
            if (!part.Decl && _main.Children.Find(c => c.Name == "LineIds" && c.Attrs.GetValueOrDefault("Name") == part.LineIds) is { } ids) Remove(ids);
        }
        foreach (var n in _main.Children.Where(c => c.Name == "LineIds" && StFormatter.ConflictRx().IsMatch(Xml[c.InnerStart..c.InnerEnd]))) Remove(n);
        var result = new StringBuilder(Xml);
        foreach (var e in edits.OrderByDescending(e => e.Start)) result.Remove(e.Start, e.End - e.Start).Insert(e.Start, e.Text);
        return result.ToString();
    }

    public string IndentUnit(FormatOptions options) => StFormatter.IndentUnit(Parts.Where(p => p.St).Select(p => (p.Text, p.Decl)), options.Indent);

    /// <summary>Formats every section. A section that cannot be formatted stays as it is and is listed in the errors.</summary>
    public (IReadOnlyList<(TcPart Part, string Text)> Changes, IReadOnlyList<(TcPart Part, StError Error)> Errors) Format(FormatOptions options)
    {
        var unit = IndentUnit(options);
        var changes = new List<(TcPart, string)>();
        var errors = new List<(TcPart, StError)>();
        foreach (var p in Parts.Where(p => p.St))
        {
            var r = StFormatter.Format(p.Text, p.Decl, options, unit);
            if (r.Error is not null) errors.Add((p, r.Error));
            else if (r.Text != p.Text) changes.Add((p, r.Text));
        }
        return (changes, errors);
    }

    private static readonly UTF8Encoding Utf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>The text of a file (UTF-8, without BOM) and its bytes.</summary>
    public static (string Text, byte[] Bytes) Read(string path)
    {
        var bytes = File.ReadAllBytes(path);
        var bom = HasBom(bytes) ? 3 : 0;
        if (bytes.AsSpan().StartsWith("TcEncryptedFile"u8)) return ("TcEncryptedFile", bytes);
        try { return (Utf8.GetString(bytes, bom, bytes.Length - bom), bytes); }
        catch (DecoderFallbackException) { throw new IECodeException(ExitCodes.Failed, $"'{path}' is not UTF-8."); }
    }

    private static bool HasBom(byte[] b) => b.AsSpan().StartsWith((ReadOnlySpan<byte>)[0xEF, 0xBB, 0xBF]);

    /// <summary>Replaces the file in one step, unless it changed since it was read.</summary>
    public static void Write(string path, byte[] original, string text)
    {
        byte[] updated = [.. HasBom(original) ? original[..3] : [], .. Utf8.GetBytes(text)];
        var edit = new PlannedEdit(path, original, updated, []);
        var staged = edit.Stage();
        try { edit.Commit(staged); } catch { PlannedEdit.Discard(staged); throw; }
    }

    private static readonly HashSet<string> SkippedFolders = new(StringComparer.OrdinalIgnoreCase) { "_CompileInfo", "_Boot", "_Libraries", "node_modules" };

    /// <summary>
    /// Object files below the paths: object files themselves, folders, and the folders of a .plcproj or of the PLC projects of a .sln.
    /// Build output, copied libraries and folders that start with a dot are skipped.
    /// </summary>
    public static IReadOnlyList<string> Discover(IReadOnlyList<string> paths)
    {
        var files = new SortedSet<string>(StringComparer.Ordinal);
        var options = new EnumerationOptions { AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = true };
        void Folder(string dir)
        {
            foreach (var f in Directory.EnumerateFiles(dir, "*", options)) if (IsObjectFile(f)) files.Add(f);
            foreach (var d in Directory.EnumerateDirectories(dir, "*", options))
                if (!SkippedFolders.Contains(Path.GetFileName(d)) && !Path.GetFileName(d).StartsWith('.')) Folder(d);
        }
        foreach (var p in paths)
        {
            var full = Path.GetFullPath(p);
            if (Directory.Exists(full)) Folder(full);
            else if (!File.Exists(full)) throw new IECodeException(ExitCodes.NotFound, $"'{p}' does not exist.");
            else if (IsObjectFile(full)) files.Add(full);
            else if (Path.GetExtension(full).ToLowerInvariant() is ".sln" or ".plcproj")
                foreach (var plc in PlcProjectFile.Discover([full])) Folder(Path.GetDirectoryName(plc)!);
            else throw new IECodeException(ExitCodes.Usage, $"'{p}' is no PLC object file, .plcproj, .sln or folder.");
        }
        return [.. files];
    }
}
