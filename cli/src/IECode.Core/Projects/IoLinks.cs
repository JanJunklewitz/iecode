using System.Text;
using System.Text.RegularExpressions;

namespace IECode.Core.Projects;

/// <summary>A link between a PLC / NC variable and an IO channel ("Mappings" of a TwinCAT project).</summary>
/// <remarks>
/// The init properties split the two sides for callers (see <see cref="IoLinks.Split"/>); they are filled by
/// <see cref="IoLinks.Load"/> and empty for links from <see cref="IoLinks.Extract"/>.
/// </remarks>
public sealed record IoLink(string Variable, string Io, IReadOnlyDictionary<string, string> Attributes, string File)
{
    public string AttributeText => string.Join(' ', Attributes.OrderBy(a => a.Key, StringComparer.Ordinal).Select(a => $"{a.Key}={a.Value}"));

    /// <summary>
    /// The system project the link belongs to, as the caller names it: <c>io links</c> uses the path relative to the
    /// given folder (<see cref="IoLinks.ProjectLabel"/>), <see cref="IoLinks.Load"/> the file name.
    /// </summary>
    public string Project { get; init; } = "";
    /// <summary>IO device, e.g. "Device 1 (EtherCAT)".</summary>
    public string Device { get; init; } = "";
    /// <summary>Boxes between the device and <see cref="Box"/>, joined with ^.</summary>
    public string BoxPath { get; init; } = "";
    public string Box { get; init; } = "";
    /// <summary>Text in the last parentheses of the box name, e.g. "EL1008".</summary>
    public string BoxType { get; init; } = "";
    /// <summary>PDO / channel below the box, e.g. "Channel 1".</summary>
    public string Channel { get; init; } = "";
    /// <summary>Entry name as stored; TwinCAT may have set it to a linked variable's name.</summary>
    public string Entry { get; init; } = "";
    /// <summary>PDO entry index "0x7000:01": stable when the entry is renamed.</summary>
    public string EntryIndex { get; init; } = "";
    public string DataType { get; init; } = "";
    /// <summary>"input" or "output" from the PLC's point of view; empty when unknown and for IO-to-IO links.</summary>
    public string Direction { get; init; } = "";
    /// <summary>PLC project name, or "NC" for an NC link.</summary>
    public string PlcProject { get; init; } = "";
    /// <summary>PLC task (without " Inputs" / " Outputs"), or the NC task.</summary>
    public string PlcTask { get; init; } = "";
    public string PlcSymbol { get; init; } = "";
    public string Size { get; init; } = "";
    /// <summary>Bit offset on the <see cref="Variable"/> side (OffsA or OffsB, whichever belongs to it).</summary>
    public string OffsVariable { get; init; } = "";
    /// <summary>Bit offset on the <see cref="Io"/> side.</summary>
    public string OffsIo { get; init; } = "";
}

public enum IoChangeKind { Added, Removed, Moved, Changed }

public sealed record IoChange(IoChangeKind Kind, string Variable, string? Before, string? After, string? Details = null);

/// <summary>
/// Reads IO links from .tsproj / .xti files:
/// <c>&lt;Mappings&gt;&lt;OwnerA Name="TIPC^…"&gt;&lt;OwnerB Name="TIID^…"&gt;&lt;Link VarA="…" VarB="…"/&gt;</c>.
/// The IO side (TIID^…) always ends up in <see cref="IoLink.Io"/>. Same rules as the VS Code extension;
/// reading and the hardware tree are in <see cref="IoTree"/>.
/// </summary>
public static partial class IoLinks
{
    /// <summary>Links of one .tsproj / .xti file (its active &lt;Mappings&gt;).</summary>
    public static IReadOnlyList<IoLink> Extract(string xml, string file) => Sort(IoTree.LinksOfFile(xml, file).Select(ToIoLink));

    /// <summary>Variable / IO view of a link: the IO side (TIID^…) goes into <see cref="IoLink.Io"/> unless both or neither side is IO.</summary>
    public static IoLink ToIoLink(HwLink l)
    {
        var swap = IsIo(l.Left) && !IsIo(l.Right);
        return new IoLink(swap ? l.Right : l.Left, swap ? l.Left : l.Right, l.Attributes, l.File)
        {
            Size = l.Size ?? "",
            OffsVariable = (swap ? l.OffsRight : l.OffsLeft) ?? "",
            OffsIo = (swap ? l.OffsLeft : l.OffsRight) ?? "",
        };
    }

    /// <summary>
    /// Fills the split fields of a link: device, box, channel and entry of the IO side (the deepest box of the
    /// snapshot's catalogue ends the box part), the PDO entry's index and type, the direction and the PLC / NC side.
    /// </summary>
    public static IoLink Split(IoLink link, IoSnapshot snapshot, string project, HashSet<string>? boxes = null)
    {
        boxes ??= BoxSet(snapshot);
        string device = "", boxPath = "", box = "", channel = "", entry = "", direction = "";
        IoEntry? info = null;
        if (IsIo(link.Io))
        {
            var parts = link.Io.Split('^');
            device = parts.Length > 1 ? parts[1] : "";
            // deepest catalogue box that prefixes the path; the device itself (2 parts) is not a box
            var end = 2;
            for (var i = parts.Length - 1; i > 2; i--)
                if (boxes.Contains(string.Join('^', parts[..i]))) { end = i; break; }
            if (end > 2)
            {
                box = parts[end - 1];
                boxPath = string.Join('^', parts[2..(end - 1)]);
            }
            var rest = parts[Math.Min(end, parts.Length)..];
            if (rest.Length == 1) entry = rest[0];
            else if (rest.Length > 1) { channel = rest[0]; entry = string.Join('^', rest[1..]); }
            // the whole entry path: a sub-entry (Status^Underrange) is stored flat and keyed that way by the catalogue
            if (rest.Length > 1)
                snapshot.Entries.TryGetValue($"{string.Join('^', parts[..end])}^{channel}^{entry}", out info);
            // the PDO's InOut, else an Inputs / Outputs group above the leaf (the leaf is an entry name, which may be anything)
            if (info is not null) direction = info.Output ? "output" : "input";
            else if (rest.Length > 1 && rest[..^1].Contains("Inputs")) direction = "input";
            else if (rest.Length > 1 && rest[..^1].Contains("Outputs")) direction = "output";
            // IO to IO (e.g. a safety logic terminal): no PLC whose point of view the direction could describe
            if (IsIo(link.Variable)) direction = "";
        }

        string plcProject = "", plcTask = "", plcSymbol = "";
        if (PlcVariable().Match(link.Variable) is { Success: true } m)
        {
            // the PLC task's Inputs / Outputs is TwinCAT's own statement, so it wins over the IO side
            (plcProject, plcTask, plcSymbol) = (m.Groups[1].Value, m.Groups[2].Value, m.Groups[4].Value);
            direction = m.Groups[3].Value == "Inputs" ? "input" : "output";
        }
        else if (link.Variable.StartsWith("TINC^", StringComparison.Ordinal) && link.Variable.Split('^', 3) is { Length: 3 } nc)
        {
            // an NC.xti without a task name leaves its placeholder or no task segment at all (TINC^Axes^…)
            (plcProject, plcTask, plcSymbol) = nc[1] switch
            {
                "__FILENAME__" => ("NC", "", nc[2]),
                "Axes" => ("NC", "", $"{nc[1]}^{nc[2]}"),
                _ => ("NC", nc[1], nc[2]),
            };
            var segments = plcSymbol.Split('^');
            if (direction == "" && segments.Contains("Inputs")) direction = "input";
            else if (direction == "" && segments.Contains("Outputs")) direction = "output";
        }

        return link with
        {
            Project = project, Device = device, BoxPath = boxPath, Box = box, BoxType = BoxTypeOf(box), Channel = channel, Entry = entry,
            EntryIndex = info?.Index ?? "", DataType = info?.DataType ?? "", Direction = direction,
            PlcProject = plcProject, PlcTask = plcTask, PlcSymbol = plcSymbol,
        };
    }

    private static HashSet<string> BoxSet(IoSnapshot snapshot) => snapshot.Boxes.Concat(snapshot.InlineBoxes).ToHashSet(StringComparer.Ordinal);

    private static string BoxTypeOf(string box)
    {
        var close = box.LastIndexOf(')');
        var open = close > 0 ? box.LastIndexOf('(', close) : -1;
        return open >= 0 ? box[(open + 1)..close].Trim() : "";
    }

    // any instance name: a PLC project renamed after its instance was created keeps the old instance name
    [GeneratedRegex(@"^TIPC\^([^^]+)\^[^^]+\^([^^]+) (Inputs|Outputs)\^(.+)$")]
    private static partial Regex PlcVariable();

    private static List<IoLink> Sort(IEnumerable<IoLink> links) =>
        links.OrderBy(l => l.Variable, StringComparer.Ordinal).ThenBy(l => l.Io, StringComparer.Ordinal).ToList();

    private static bool IsIo(string path) => path.StartsWith("TIID^", StringComparison.Ordinal);

    /// <summary>Compares two sets of links per variable: moved (other channel), added, removed, changed (same channel, other Size / offsets).</summary>
    public static IReadOnlyList<IoChange> Diff(IEnumerable<IoLink> before, IEnumerable<IoLink> after)
    {
        static Dictionary<string, Dictionary<string, IoLink>> Group(IEnumerable<IoLink> links) =>
            links.GroupBy(l => l.Variable).ToDictionary(g => g.Key, g => g.GroupBy(l => l.Io).ToDictionary(x => x.Key, x => x.First()));
        var a = Group(before);
        var b = Group(after);
        var changes = new List<IoChange>();
        foreach (var variable in a.Keys.Union(b.Keys).Order(StringComparer.Ordinal))
        {
            a.TryGetValue(variable, out var was);
            b.TryGetValue(variable, out var now);
            if (was is null) { changes.AddRange(now!.Keys.Select(io => new IoChange(IoChangeKind.Added, variable, null, io))); continue; }
            if (now is null) { changes.AddRange(was.Keys.Select(io => new IoChange(IoChangeKind.Removed, variable, io, null))); continue; }
            var gone = was.Keys.Where(io => !now.ContainsKey(io)).ToList();
            var fresh = now.Keys.Where(io => !was.ContainsKey(io)).ToList();
            var pairs = Math.Min(gone.Count, fresh.Count);
            for (var i = 0; i < pairs; i++) changes.Add(new IoChange(IoChangeKind.Moved, variable, gone[i], fresh[i]));
            changes.AddRange(gone.Skip(pairs).Select(io => new IoChange(IoChangeKind.Removed, variable, io, null)));
            changes.AddRange(fresh.Skip(pairs).Select(io => new IoChange(IoChangeKind.Added, variable, null, io)));
            foreach (var (io, link) in now)
                if (was.TryGetValue(io, out var old) && old.AttributeText != link.AttributeText)
                    changes.Add(new IoChange(IoChangeKind.Changed, variable, io, io, $"{(old.AttributeText is "" ? "–" : old.AttributeText)} → {(link.AttributeText is "" ? "–" : link.AttributeText)}"));
        }
        return changes;
    }

    /// <summary>Last <paramref name="segments"/> parts of a TwinCAT tree path, e.g. "Term 2 (EL1008)^Channel 1^Input".</summary>
    public static string Short(string? path, int segments = 3)
    {
        if (string.IsNullOrEmpty(path)) return "";
        var parts = path.Split('^');
        return parts.Length <= segments ? path : "…^" + string.Join('^', parts[^segments..]);
    }

    private static string Csv(string? s) => s is null ? "" : s.IndexOfAny([';', '"', '\n', '\r']) >= 0 ? $"\"{s.Replace("\"", "\"\"")}\"" : s;

    public static string ToCsv(IEnumerable<IoLink> links)
    {
        // the first four columns are the original format; new columns go at the end
        var sb = new StringBuilder("Variable;IO;Attributes;File;Project;Device;BoxPath;Box;BoxType;Channel;Entry;EntryIndex;DataType;Direction;PlcProject;PlcTask;PlcSymbol;Size;OffsVariable;OffsIo\n");
        foreach (var l in links)
            sb.AppendJoin(';', new[] { l.Variable, l.Io, l.AttributeText, l.File, l.Project, l.Device, l.BoxPath, l.Box, l.BoxType, l.Channel, l.Entry,
                l.EntryIndex, l.DataType, l.Direction, l.PlcProject, l.PlcTask, l.PlcSymbol, l.Size, l.OffsVariable, l.OffsIo }.Select(Csv)).Append('\n');
        return sb.ToString();
    }

    public static string ToCsv(IEnumerable<IoChange> changes)
    {
        var sb = new StringBuilder("Change;Variable;Before;After;Details\n");
        foreach (var c in changes) sb.Append($"{c.Kind.ToString().ToLowerInvariant()};{Csv(c.Variable)};{Csv(c.Before)};{Csv(c.After)};{Csv(c.Details)}\n");
        return sb.ToString();
    }

    /// <summary>
    /// Links of a TwinCAT project (.tsproj plus the .xti files it references) in the working copy,
    /// or at a git commit when <paramref name="gitRef"/> is set.
    /// </summary>
    public static IReadOnlyList<IoLink> Load(string tsproj, string? gitRef) => Of(IoTree.Load(tsproj, gitRef), Path.GetFileName(tsproj));

    /// <summary>The links of a snapshot with their split fields (<see cref="Split"/>), sorted; <paramref name="project"/> names the project in <see cref="IoLink.Project"/>.</summary>
    public static IReadOnlyList<IoLink> Of(IoSnapshot snapshot, string project)
    {
        var boxes = BoxSet(snapshot);
        return Sort(snapshot.Links.Select(l => Split(ToIoLink(l), snapshot, project, boxes)));
    }

    /// <summary>
    /// How a project is named in the output: its path relative to what the user gave (a folder, or the folder of a
    /// .tsproj / .sln), with '/', so two projects with the same file name (e.g. a real and a simulation project) differ.
    /// </summary>
    public static string ProjectLabel(string tsproj, string? pathOrFolder)
    {
        var p = Path.GetFullPath(string.IsNullOrEmpty(pathOrFolder) ? "." : pathOrFolder);
        var baseDir = File.Exists(p) ? Path.GetDirectoryName(p)! : p;
        return Path.GetRelativePath(baseDir, tsproj).Replace('\\', '/');
    }

    /// <summary>The .tsproj files a user meant: a .tsproj, the system projects of a .sln, or all .tsproj below a folder.</summary>
    public static IReadOnlyList<string> FindProjects(string? pathOrFolder)
    {
        var p = Path.GetFullPath(string.IsNullOrEmpty(pathOrFolder) ? "." : pathOrFolder);
        if (File.Exists(p))
        {
            if (p.EndsWith(".tsproj", StringComparison.OrdinalIgnoreCase)) return [p];
            if (p.EndsWith(".sln", StringComparison.OrdinalIgnoreCase))
                return SolutionFile.Load(p).TwinCatProjects.Where(t => !t.IsPlcOnly).Select(t => t.Path).ToList();
            throw new IECodeException(ExitCodes.Usage, $"'{pathOrFolder}' is not a .tsproj or .sln.");
        }
        if (!Directory.Exists(p)) throw new IECodeException(ExitCodes.NotFound, $"'{pathOrFolder}' does not exist.");
        return Directory.EnumerateFiles(p, "*.tsproj", new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 6 })
            .Where(f => !Path.GetRelativePath(p, f).Split(Path.DirectorySeparatorChar).SkipLast(1).Any(s => s.StartsWith('_') || s.StartsWith('.')))
            .Order(StringComparer.OrdinalIgnoreCase).ToList();
    }
}
