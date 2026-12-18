using System.CommandLine;
using System.Text;
using IECode.Core;
using IECode.Core.St;
using static IECode.Cli.Runner;

namespace IECode.Cli.Commands;

/// <summary><c>iecode format</c> and <c>iecode lint</c>: Structured Text in object files, without TwinCAT and on any OS.</summary>
internal static class CodeCommands
{
    private static Argument<string[]> PathsArg() => new("paths")
    {
        Description = "Object files (.TcPOU, .TcDUT, .TcGVL, .TcIO), folders, .plcproj or .sln (default: current folder)",
        Arity = ArgumentArity.ZeroOrMore,
    };

    private static IReadOnlyList<string> Files(Context ctx, Argument<string[]> paths)
    {
        var given = ctx.Get(paths);
        var files = TcObjectFile.Discover(given.Length > 0 ? given : ["."]);
        return files.Count > 0 ? files : throw new IECodeException(ExitCodes.NotFound, "No PLC object files (.TcPOU, .TcDUT, .TcGVL, .TcIO) found.");
    }

    private static string Shown(string file)
    {
        var rel = Path.GetRelativePath(".", file);
        return rel.StartsWith("..", StringComparison.Ordinal) ? file : rel;
    }

    /// <summary>The config per folder; its warnings are printed once.</summary>
    private static Func<string, IECodeConfig> Configs(Context ctx)
    {
        var byFolder = new Dictionary<string, IECodeConfig>();
        var told = new HashSet<string>();
        return file =>
        {
            var dir = Path.GetDirectoryName(file)!;
            if (byFolder.TryGetValue(dir, out var known)) return known;
            var config = IECodeConfig.ForFolder(dir);
            foreach (var w in config.Warnings) if (told.Add(w)) ctx.Log.Warn(w);
            return byFolder[dir] = config;
        };
    }

    public static Command Format()
    {
        var paths = PathsArg();
        var check = new Option<bool>("--check") { Description = $"Write nothing; exit {ExitCodes.FormatNeeded} when a file is not formatted (CI)" };
        var diff = new Option<bool>("--diff") { Description = "Write nothing; show the changed lines" };
        var cmd = new Command("format", "Format Structured Text in object files: indentation, spaces, aligned declarations, keyword case (settings: .iecode.json)") { paths, check, diff };
        Action(cmd, ctx =>
        {
            var files = Files(ctx, paths);
            var configOf = Configs(ctx);
            bool write = !ctx.Get(check) && !ctx.Get(diff);
            var changed = new List<object>();
            int failed = 0, encrypted = 0, unchanged = 0;
            // a broken .iecode.json stops the command before the first write: formatting with other settings than meant would be worse
            foreach (var file in files) configOf(file);
            foreach (var file in files)
            {
                void Problem(string message, int? line = null, int? column = null)
                    => ctx.Log.Add(new Diagnostic(Severity.Error, message, "format", file, null, line, column));
                var config = configOf(file);
                try
                {
                    var (text, bytes) = TcObjectFile.Read(file);
                    if (TcObjectFile.IsEncrypted(text)) { encrypted++; ctx.Log.Detail($"{Shown(file)}: encrypted, skipped"); continue; }
                    if (TcObjectFile.Parse(text) is not { } obj) { ctx.Log.Detail($"{Shown(file)}: no PLC object, skipped"); continue; }
                    var (changes, errors) = obj.Format(config.Format);
                    foreach (var (part, e) in errors)
                    {
                        var at = obj.PositionOf(part, e.Line, 0);
                        Problem($"{part.Title} not formatted: {e.Message}", at.Line);
                    }
                    if (errors.Count > 0) failed++;
                    if (changes.Count == 0) { if (errors.Count == 0) unchanged++; continue; }
                    if (write) TcObjectFile.Write(file, bytes, obj.With(changes));
                    var shown = ctx.Get(diff) ? string.Concat(changes.Select(c => Changes(obj, c.Part, c.Text))) : null;
                    changed.Add(new { file, sections = changes.Select(c => c.Part.Title), diff = shown });
                    ctx.Log.Info(write ? $"formatted  {Shown(file)}" : $"would format  {Shown(file)}");
                    if (shown is not null) ctx.Log.Info(shown.TrimEnd('\n'));
                }
                catch (XmlConflictException e) { failed++; Problem(e.Message); }
                catch (XmlScanException e) { failed++; Problem($"not well-formed XML: {e.Message}"); }
                catch (IECodeException e) { failed++; Problem(e.Message); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { failed++; Problem(e.Message); }
            }
            var data = new { files = files.Count, changed, unchanged, failed, encrypted, written = write };
            var summary = $"{files.Count} file(s): {changed.Count} {(write ? "formatted" : "to format")}, {unchanged} unchanged{(encrypted > 0 ? $", {encrypted} encrypted" : "")}{(failed > 0 ? $", {failed} with errors" : "")}";
            if (failed > 0)
            {
                ctx.Log.Error(summary);
                return new Outcome(ExitCodes.Failed, data, summary);
            }
            if (ctx.Get(check) && changed.Count > 0)
            {
                ctx.Log.Error(summary);
                return new Outcome(ExitCodes.FormatNeeded, data, summary, "Run 'iecode format' without --check to format them.");
            }
            ctx.Log.Success(summary);
            return Outcome.Ok(data);
        });
        return cmd;
    }

    /// <summary>The changed lines of a section. The formatter only edits lines and drops blank ones, so both texts are walked together.</summary>
    private static string Changes(TcObjectFile obj, TcPart part, string text)
    {
        string[] a = part.Text.Split('\n'), b = text.Split('\n');
        var sb = new StringBuilder($"@@ {part.Title} @@\n");
        var first = obj.PositionOf(part, 0, 0).Line;
        for (int i = 0, j = 0; i < a.Length || j < b.Length;)
        {
            if (i < a.Length && a[i].Trim().Length == 0 && (j >= b.Length || b[j].Length > 0)) { sb.Append($"{first + i,5} -{a[i]}\n"); i++; continue; }
            if (i < a.Length && j < b.Length && a[i] == b[j]) { i++; j++; continue; }
            if (i < a.Length) sb.Append($"{first + i,5} -{a[i]}\n");
            if (j < b.Length) sb.Append($"      +{b[j]}\n");
            i++; j++;
        }
        return sb.ToString();
    }

    public static Command Lint()
    {
        var paths = PathsArg();
        var rule = new Option<string[]>("--rule") { Description = "Level of a rule for this run: <id>=error|warning|info|hint|off (repeatable; wins over .iecode.json)", AllowMultipleArgumentsPerToken = false };
        var failOn = new Option<string>("--fail-on") { Description = $"Exit {ExitCodes.LintFindings} on findings of this level or worse: error | warning | info | never", DefaultValueFactory = _ => "error" };
        failOn.AcceptOnlyFromAmong("error", "warning", "info", "never");
        var cmd = new Command("lint", "Check object files: XML structure and Structured Text rules (settings: .iecode.json)\nRules: "
            + string.Join(", ", StructureRules.All.Concat(CodeRules.All).Select(r => r.Id))) { paths, rule, failOn };
        Action(cmd, ctx =>
        {
            var rules = StructureRules.All.Concat(CodeRules.All).ToDictionary(r => r.Id, r => r.Level);
            var overrides = new Dictionary<string, Level>();
            foreach (var r in ctx.Get(rule) ?? [])
            {
                var eq = r.IndexOf('=');
                var level = eq < 0 ? null : IECodeConfig.ParseLevel(r[(eq + 1)..].Trim().ToLowerInvariant());
                if (level is null) throw new IECodeException(ExitCodes.Usage, $"--rule '{r}': expected <id>=error|warning|info|hint|off.");
                var id = r[..eq].Trim();
                if (!rules.ContainsKey(id)) throw new IECodeException(ExitCodes.Usage, $"Unknown rule '{id}'.", "Rules: " + string.Join(", ", rules.Keys));
                overrides[id] = level.Value;
            }
            var files = Files(ctx, paths);
            var configOf = Configs(ctx);
            // a lint run lists everything; --max-errors still limits it when given
            if (ctx.Parse.GetValue(Globals.MaxErrors) is null) ctx.Log.MaxErrors = 0;
            var counts = new Dictionary<Level, int> { [Level.Error] = 0, [Level.Warning] = 0, [Level.Info] = 0, [Level.Hint] = 0 };
            var perRule = new SortedDictionary<string, int>(StringComparer.Ordinal);
            var failed = 0;
            foreach (var file in files)
            {
                var config = configOf(file);
                Level LevelOf(string id) => overrides.TryGetValue(id, out var o) ? o : config.Rules.TryGetValue(id, out var c) ? c : rules[id];
                var found = new List<(string Rule, string Message, int Line, int Column)>();
                try
                {
                    var (text, _) = TcObjectFile.Read(file);
                    if (TcObjectFile.IsEncrypted(text)) { ctx.Log.Detail($"{Shown(file)}: encrypted, skipped"); continue; }
                    var structure = StructureRules.Check(text, file, config.NamingPrefixes);
                    found.AddRange(structure.Select(f => (f.Rule, f.Message, TcObjectFile.LineOf(text, f.Offset).Line, TcObjectFile.LineOf(text, f.Offset).Column)));
                    if (!structure.Any(f => f.Rule is "xml-parse" or "merge-conflict") && TcObjectFile.Parse(text) is { } obj)
                        foreach (var f in CodeRules.Check(obj.Parts, LevelOf("not-formatted") == Level.Off ? null : config.Format))
                        {
                            var at = obj.PositionOf(f.Part, f.Line, f.Col);
                            found.Add((f.Rule, f.Message, at.Line, at.Column));
                        }
                }
                catch (Exception e) when (e is IECodeException or IOException or UnauthorizedAccessException)
                {
                    failed++;
                    ctx.Log.Add(new Diagnostic(Severity.Error, e.Message, File: file));
                    continue;
                }
                var listed = found.Select(f => (f, Level: LevelOf(f.Rule))).Where(x => x.Level != Level.Off).ToList();
                if (!ctx.Log.Json && listed.Any(x => ctx.Log.Verbose || x.Level is Level.Error or Level.Warning)) ctx.Log.Step(Shown(file));
                foreach (var (f, level) in listed.OrderBy(x => x.f.Line).ThenBy(x => x.f.Column))
                {
                    counts[level]++;
                    perRule[f.Rule] = perRule.GetValueOrDefault(f.Rule) + 1;
                    var severity = level switch { Level.Error => Severity.Error, Level.Warning => Severity.Warning, _ => Severity.Info };
                    ctx.Log.Add(new Diagnostic(severity, f.Message, f.Rule, file, null, f.Line, f.Column));
                }
            }
            var minor = counts[Level.Info] + counts[Level.Hint];
            var data = new { files = files.Count, errors = counts[Level.Error], warnings = counts[Level.Warning], infos = counts[Level.Info], hints = counts[Level.Hint], rules = perRule, failed };
            var summary = $"{files.Count} file(s): {counts[Level.Error]} error(s), {counts[Level.Warning]} warning(s), {minor} info(s) and hint(s)";
            if (failed > 0)
            {
                summary += $"; {failed} file(s) could not be read";
                ctx.Log.Error(summary);
                return new Outcome(ExitCodes.Failed, data, summary);
            }
            var bad = ctx.Get(failOn) switch
            {
                "never" => 0, "info" => counts.Values.Sum(), "warning" => counts[Level.Error] + counts[Level.Warning], _ => counts[Level.Error],
            };
            if (bad > 0)
            {
                ctx.Log.Error(summary);
                return new Outcome(ExitCodes.LintFindings, data, summary);
            }
            ctx.Log.Success(summary + (minor > 0 && !ctx.Log.Verbose ? " (-v lists them)" : ""));
            return Outcome.Ok(data);
        });
        return cmd;
    }
}
