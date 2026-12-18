using System.Text.RegularExpressions;

namespace IECode.Core.St;

/// <summary>Position: offset in the XML text.</summary>
public sealed record StructureFinding(string Rule, string Message, int Offset);

/// <summary>
/// Rules that read one PLC object file as raw XML and check what TwinCAT needs to load it. Port of
/// <c>extension/src/core/structureRules.ts</c> (without its quick fixes): keep both in step (testdata/st-lint).
/// </summary>
public static partial class StructureRules
{
    public static readonly IReadOnlyList<LintRule> All =
    [
        new("xml-parse", Level.Error, "The file is not well-formed XML"),
        new("merge-conflict", Level.Error, "The XML structure contains git conflict markers"),
        new("guid-format", Level.Error, "An Id attribute is not a GUID in braces"),
        new("guid-unique", Level.Error, "The same Id is used twice in one file"),
        new("name-mismatch", Level.Error, "The Name attribute of a method or property differs from its declaration"),
        new("file-name-mismatch", Level.Warning, "The object name differs from the file name"),
        new("member-structure", Level.Error, "A method or property lacks its declaration, implementation or accessor"),
        new("lineids-orphan", Level.Warning, "A LineIds entry names nothing in the object"),
        new("naming-prefix", Level.Hint, "The object name lacks the configured prefix of its kind (needs namingPrefixes)"),
    ];

    [GeneratedRegex(@"^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex GuidRx();
    [GeneratedRegex(@"([^\s=<>/]+)\s*=\s*""([^""]*)""")]
    private static partial Regex Attribute();
    [GeneratedRegex(@"\(\*[\s\S]*?\*\)|//[^\n]*|\{[^}]*\}")]
    private static partial Regex Noise();
    [GeneratedRegex(@"^\s*(?:METHOD|PROPERTY)\b(?:\s+(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|FINAL|ABSTRACT|OVERRIDE)\b)*\s+([A-Za-z_][A-Za-z0-9_]*)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex DeclaredName();
    [GeneratedRegex(@"^\s*(FUNCTION_BLOCK|PROGRAM|FUNCTION|INTERFACE|VAR_GLOBAL|TYPE)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex KindRx();
    [GeneratedRegex(@"\b(STRUCT|UNION)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex StructOrUnion();
    [GeneratedRegex(@"^\s*TYPE\s+[A-Za-z0-9_]+\s*:\s*\(", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex EnumRx();
    [GeneratedRegex(@"\bABSTRACT\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex AbstractRx();

    /// <summary>Start of an attribute's value, or of the tag when it is absent.</summary>
    private static int AttrAt(string src, XNode node, string name)
    {
        var tag = src[(node.Start + 1 + node.Name.Length)..Math.Max(node.InnerStart, node.Start + 1 + node.Name.Length)];
        foreach (Match m in Attribute().Matches(tag)) if (m.Groups[1].Value == name) return node.Start + 1 + node.Name.Length + m.Groups[2].Index;
        return node.Start;
    }

    private static string? DeclText(string src, XNode? decl) => decl is null ? null : decl.CDataText ?? src[decl.InnerStart..decl.InnerEnd];
    private static string StripNoise(string text) => Noise().Replace(text, " ");

    private static string? KindOf(string decl)
    {
        var t = StripNoise(decl);
        var m = KindRx().Match(t);
        if (!m.Success) return null;
        return m.Groups[1].Value.ToUpperInvariant() switch
        {
            "VAR_GLOBAL" => "GVL",
            "TYPE" => StructOrUnion().Matches(t).Select(x => x.Value.ToUpperInvariant()).ToList() is { Count: > 0 } words ? words.Contains("STRUCT") ? "STRUCT" : "UNION"
                : EnumRx().IsMatch(t) ? "ENUM" : "ALIAS",
            var k => k,
        };
    }

    private static IEnumerable<XNode> Walk(XNode n) => n.Children.SelectMany(Walk).Prepend(n);

    /// <param name="xml">The file without BOM.</param>
    public static List<StructureFinding> Check(string xml, string file, IReadOnlyDictionary<string, string>? namingPrefixes = null)
    {
        var found = new List<StructureFinding>();
        void Add(string rule, string message, int at) => found.Add(new(rule, message, at));
        if (TcObjectFile.IsEncrypted(xml)) return found;   // a protected object is binary: nothing to check

        XNode root;
        try { root = TcObjectFile.ParseXml(xml); }
        catch (XmlConflictException)
        {
            Add("merge-conflict", "The XML structure has unresolved merge conflict markers", StFormatter.ConflictRx().Match(xml).Index);
            return found;
        }
        catch (XmlScanException e)
        {
            Add("xml-parse", $"The file is not well-formed XML: {e.Message}", e.At);
            return found;
        }
        if (TcObjectFile.MainOf(root) is not { } main) return found;
        var isItf = main.Name == "Itf";
        var name = main.Attrs.GetValueOrDefault("Name");

        // Ids: format, then uniqueness (the later duplicate is reported)
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var n in Walk(main))
        {
            if (n.Name is "LineId" or "LineIds" || !n.Attrs.TryGetValue("Id", out var id)) continue;   // a LineId's Id is a line number
            if (!GuidRx().IsMatch(id))
                Add("guid-format", $"Id \"{id}\" of {n.Name}{(n.Attrs.TryGetValue("Name", out var nn) && nn != "" ? " " + nn : "")} is not a GUID in braces", AttrAt(xml, n, "Id"));
            else if (!seen.Add(id)) Add("guid-unique", $"Id {id} is used more than once in this file", AttrAt(xml, n, "Id"));
        }

        var baseName = Path.GetFileNameWithoutExtension(file);
        if (name is not null && !name.Equals(baseName, StringComparison.OrdinalIgnoreCase))
            Add("file-name-mismatch", $"Object name \"{name}\" differs from the file name \"{baseName}\"", AttrAt(xml, main, "Name"));
        if (namingPrefixes is not null && name is not null && DeclText(xml, main.Child("Declaration")) is { } mainDecl
            && (isItf ? "INTERFACE" : KindOf(mainDecl)) is { } kind && namingPrefixes.TryGetValue(kind, out var prefix) && prefix != ""
            && !name.StartsWith(prefix, StringComparison.Ordinal))
            Add("naming-prefix", $"{kind} names should start with \"{prefix}\"", AttrAt(xml, main, "Name"));

        foreach (var m in main.Children.Where(c => c.Name is "Method" or "Property"))
        {
            var text = DeclText(xml, m.Child("Declaration"));
            var memberName = m.Attrs.GetValueOrDefault("Name");
            var at = AttrAt(xml, m, "Name");
            if (text is null) Add("member-structure", $"{m.Name} {memberName} has no Declaration", at);
            if (m.Name == "Method")
            {
                if (text is not null && !isItf && m.Child("Implementation") is null && !AbstractRx().IsMatch(StripNoise(text)))
                    Add("member-structure", $"Method {memberName} has no Implementation", at);
            }
            else if (!isItf && m.Child("Get") is null && m.Child("Set") is null)
                Add("member-structure", $"Property {memberName} has neither Get nor Set", at);
            if (text is not null && memberName is not null && DeclaredName().Match(StripNoise(text)) is { Success: true } d
                && !d.Groups[1].Value.Equals(memberName, StringComparison.OrdinalIgnoreCase))
                Add("name-mismatch", $"Name \"{memberName}\" differs from the declaration \"{d.Groups[1].Value}\"", at);
        }

        // names a LineIds entry may carry: the object, its members and the accessors of its properties
        var valid = new HashSet<string> { name ?? "" };
        foreach (var c in main.Children.Where(c => c.Name is "Method" or "Property" or "Action" or "Transition"))
        {
            var n = $"{name}.{c.Attrs.GetValueOrDefault("Name")}";
            valid.Add(n);
            if (c.Name == "Property") foreach (var a in c.Children.Where(a => a.Name is "Get" or "Set")) valid.Add($"{n}.{a.Name}");
        }
        foreach (var li in main.Children.Where(c => c.Name == "LineIds" && !valid.Contains(c.Attrs.GetValueOrDefault("Name", ""))))
            Add("lineids-orphan", $"LineIds \"{li.Attrs.GetValueOrDefault("Name")}\" names no object, member or accessor", AttrAt(xml, li, "Name"));
        return found;
    }
}
