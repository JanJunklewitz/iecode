using System.Text.Json;

namespace IECode.Core.St;

/// <summary>Severity of a lint rule.</summary>
public enum Level { Error, Warning, Info, Hint, Off }

/// <summary>
/// <c>.iecode.json</c>: formatter and lint settings the VS Code extension and this CLI share. The nearest one above a file applies.
/// Port of <c>extension/src/core/iecodeConfig.ts</c>: keep both in step.
/// </summary>
/// <param name="File">The file it was read from; null: the defaults.</param>
/// <param name="Warnings">Unknown keys: ignored, but worth telling.</param>
public sealed record IECodeConfig(string? File, FormatOptions Format, IReadOnlyDictionary<string, Level> Rules,
    IReadOnlyDictionary<string, string> NamingPrefixes, IReadOnlyList<string> Warnings)
{
    public const string FileName = ".iecode.json";
    public static readonly IECodeConfig Default = new(null, new FormatOptions(), new Dictionary<string, Level>(), new Dictionary<string, string>(), []);

    public static Level? ParseLevel(string? text) => text switch
    {
        "error" => Level.Error, "warning" => Level.Warning, "info" => Level.Info, "hint" => Level.Hint, "off" => Level.Off, _ => null,
    };

    public static IECodeConfig Parse(string text, string file)
    {
        IECodeException Bad(string detail) => new(ExitCodes.Usage, $"{file}: {detail}");
        var warnings = new List<string>();
        JsonDocument doc;
        try { doc = JsonDocument.Parse(text.TrimStart('﻿')); }
        catch (JsonException e) { throw Bad($"not valid JSON ({e.Message})"); }
        using var _ = doc;

        JsonElement? Get(JsonElement? o, string name) => o is { } e && e.TryGetProperty(name, out var v) ? v : null;
        JsonElement? Object(JsonElement? v, string name) => v is null || v.Value.ValueKind == JsonValueKind.Object ? v : throw Bad($"{name} must be an object");
        IEnumerable<JsonProperty> Properties(JsonElement? o) => o is { } e ? e.EnumerateObject() : [];
        void Unknown(JsonElement? o, string prefix, params string[] known)
        {
            foreach (var p in Properties(o)) if (!known.Contains(p.Name)) warnings.Add($"{file}: unknown key \"{prefix}{p.Name}\"");
        }
        var root = Object(doc.RootElement, "the file");
        Unknown(root, "", "$schema", "format", "lint");

        var f = Object(Get(root, "format"), "format");
        Unknown(f, "format.", "indent", "alignDeclarations", "uppercaseKeywords");
        bool Flag(string name, bool fallback) => Get(f, name)?.ValueKind switch
        {
            null => fallback, JsonValueKind.True => true, JsonValueKind.False => false, _ => throw Bad($"format.{name} must be true or false"),
        };
        int? indent = null;
        if (Get(f, "indent") is { } i)
            indent = i.ValueKind == JsonValueKind.String && i.GetString() == "auto" ? null
                : i.ValueKind == JsonValueKind.String && i.GetString() == "tab" ? 0
                : i.ValueKind == JsonValueKind.Number && i.GetDouble() is >= 1 and <= 16 and var n && n == Math.Floor(n) ? (int)n
                : throw Bad("format.indent must be \"auto\", \"tab\" or a number of spaces from 1 to 16");
        var format = new FormatOptions(indent, Flag("alignDeclarations", true), Flag("uppercaseKeywords", true));

        var l = Object(Get(root, "lint"), "lint");
        Unknown(l, "lint.", "rules", "namingPrefixes");
        var rules = new Dictionary<string, Level>();
        foreach (var p in Properties(Object(Get(l, "rules"), "lint.rules")))
            rules[p.Name] = (p.Value.ValueKind == JsonValueKind.String ? ParseLevel(p.Value.GetString()) : null)
                ?? throw Bad($"lint.rules.{p.Name} must be one of error, warning, info, hint, off");
        var prefixes = new Dictionary<string, string>();
        foreach (var p in Properties(Object(Get(l, "namingPrefixes"), "lint.namingPrefixes")))
            prefixes[p.Name] = p.Value.ValueKind == JsonValueKind.String ? p.Value.GetString()! : throw Bad($"lint.namingPrefixes.{p.Name} must be a text");
        return new(file, format, rules, prefixes, warnings);
    }

    /// <summary>The config for files in a folder: the nearest .iecode.json there or above, else the defaults.</summary>
    public static IECodeConfig ForFolder(string folder)
    {
        for (var dir = new DirectoryInfo(Path.GetFullPath(folder)); dir is not null; dir = dir.Parent)
        {
            var p = Path.Combine(dir.FullName, FileName);
            if (!System.IO.File.Exists(p)) continue;
            try { return Parse(System.IO.File.ReadAllText(p), p); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw new IECodeException(ExitCodes.Failed, $"{p}: {e.Message}", inner: e); }
        }
        return Default;
    }
}
