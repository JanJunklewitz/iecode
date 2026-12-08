using System.CommandLine;
using System.Text;
using IECode.Core;
using IECode.Core.Projects;
using static IECode.Cli.Runner;

namespace IECode.Cli.Commands;

/// <summary><c>iecode io …</c>: IO links (mappings) of TwinCAT projects and their changes in git history. Any OS.</summary>
internal static class IoCommands
{
    private static Argument<string?> PathArg() => new("path") { Description = ".tsproj, .sln or folder (default: current folder)", Arity = ArgumentArity.ZeroOrOne };

    public static Command Create()
    {
        var io = new Command("io", "IO links: list the variable ↔ channel mappings and compare them with git history");
        io.Subcommands.Add(Links());
        io.Subcommands.Add(Diff());
        return io;
    }

    private static Option<bool> FullOption() => new("--full") { Description = "Show full tree paths instead of the short form" };

    private static Option<string?> CsvOption(string what) => new("--csv") { Description = $"Also write {what} to a CSV file ('-' = only the CSV, on stdout)" };

    /// <summary>
    /// The --csv target: null without the option, "-" for stdout. A value that starts with '-' is a forgotten file
    /// name (System.CommandLine takes the next option, e.g. '--csv --full'), so it is refused instead of becoming a file.
    /// </summary>
    private static string? CsvTarget(Context ctx, Option<string?> csv)
    {
        var value = ctx.Get(csv);
        if (value is null or "-")
        {
            if (value is "-" && ctx.Log.Json) throw new IECodeException(ExitCodes.Usage, "--csv - and --json both write to stdout; give --csv a file name.");
            return value;
        }
        if (string.IsNullOrWhiteSpace(value) || value.StartsWith('-')) throw new IECodeException(ExitCodes.Usage, $"--csv needs a file name, got '{value}'.", "Use --csv <file>, or --csv - for stdout.");
        return value;
    }

    private static void WriteCsv(Context ctx, string target, string text)
    {
        if (target == "-") { Console.Out.Write(text); return; }
        File.WriteAllText(target, text, new UTF8Encoding(true));
        ctx.Log.Success($"Written {Path.GetFullPath(target)}");
    }

    private static Command Links()
    {
        var path = PathArg();
        var at = new Option<string?>("--at") { Description = "Git commit / branch / tag to read (default: working copy)" };
        var csv = CsvOption("the list");
        var full = FullOption();
        var yaml = new Option<bool>("--yaml") { Description = "Show the links as a hardware tree (device › box › terminal › channel) as YAML" };
        var cmd = new Command("links", "List the IO links of TwinCAT projects (active mappings; JSON and CSV split each link into project, device, box, channel, entry, direction, PLC task and symbol)") { path, at, csv, full, yaml };
        Action(cmd, ctx =>
        {
            var csvTarget = CsvTarget(ctx, csv);
            var toStdout = csvTarget == "-";
            if (toStdout && ctx.Get(yaml)) throw new IECodeException(ExitCodes.Usage, "--csv - and --yaml both write to stdout; give --csv a file name.");
            var result = new List<object>();
            var all = new List<IoLink>();
            foreach (var tsproj in IoLinks.FindProjects(ctx.Get(path)))
            {
                var snapshot = IoTree.Load(tsproj, ctx.Get(at));
                foreach (var w in snapshot.Warnings) ctx.Log.Warn(w);
                var links = IoLinks.Of(snapshot, IoLinks.ProjectLabel(tsproj, ctx.Get(path)));
                all.AddRange(links);
                if (ctx.Get(yaml))
                {
                    var text = IoTree.ToYaml(snapshot, $"# IO links of {Path.GetFileName(tsproj)} ({ctx.Get(at) ?? "working copy"}): {snapshot.Links.Count} link(s)");
                    foreach (var line in text.TrimEnd('\n').Split('\n')) ctx.Log.Info(line);
                    result.Add(new { project = tsproj, yaml = text });
                    continue;
                }
                var summary = $"{Path.GetFileNameWithoutExtension(tsproj)}  ({links.Count} link(s))";
                if (toStdout) { ctx.Log.Step(summary); continue; }   // stdout carries the CSV only
                ctx.Log.Info(summary);
                foreach (var l in links)
                    ctx.Log.Info(ctx.Get(full) ? $"  {l.Variable}  ↔  {l.Io}" : $"  {IoLinks.Short(l.Variable, 2),-48} ↔  {IoLinks.Short(l.Io)}");
                result.Add(new { project = tsproj, links });
            }
            // one line per link and project, sorted by project first so two projects with the same links stay apart
            if (csvTarget is not null)
                WriteCsv(ctx, csvTarget, IoLinks.ToCsv(all.OrderBy(l => l.Project, StringComparer.Ordinal).ThenBy(l => l.Variable, StringComparer.Ordinal).ThenBy(l => l.Io, StringComparer.Ordinal).ToList()));
            return Outcome.Ok(result);
        });
        return cmd;
    }

    private static Command Diff()
    {
        var path = PathArg();
        var from = new Option<string>("--from") { Description = "Older version: git commit / branch / tag, e.g. HEAD~5 or origin/main", Required = true };
        var to = new Option<string?>("--to") { Description = "Newer version (default: working copy)" };
        var csv = CsvOption("the changes");
        var fail = new Option<bool>("--fail-on-change") { Description = "Exit with code 18 if any link changed (for CI checks)" };
        var full = FullOption();
        var cmd = new Command("diff", "Compare IO links between two versions: added, removed, moved (other channel), changed (size / offsets)") { path, from, to, csv, fail, full };
        Action(cmd, ctx =>
        {
            var csvTarget = CsvTarget(ctx, csv);
            var toStdout = csvTarget == "-";
            var result = new List<object>();
            var allChanges = new List<IoChange>();
            string S(string? p, int n) => ctx.Get(full) ? p ?? "" : IoLinks.Short(p, n);
            foreach (var tsproj in IoLinks.FindProjects(ctx.Get(path)))
            {
                var before = IoLinks.Load(tsproj, ctx.Get(from));
                var after = IoLinks.Load(tsproj, ctx.Get(to));
                var changes = IoLinks.Diff(before, after);
                allChanges.AddRange(changes);
                var summary = $"{Path.GetFileNameWithoutExtension(tsproj)}: {before.Count} → {after.Count} link(s), {changes.Count} change(s)  ({ctx.Get(from)} → {ctx.Get(to) ?? "working copy"})";
                result.Add(new { project = tsproj, before = before.Count, after = after.Count, changes });
                if (toStdout) { ctx.Log.Step(summary); continue; }   // stdout carries the CSV only
                ctx.Log.Info(summary);
                foreach (var c in changes)
                {
                    var what = c.Kind switch
                    {
                        IoChangeKind.Added => $"→ {S(c.After, 3)}",
                        IoChangeKind.Removed => $"was {S(c.Before, 3)}",
                        IoChangeKind.Moved => $"{S(c.Before, 3)} → {S(c.After, 3)}",
                        _ => $"{S(c.Before, 3)}: {c.Details}",
                    };
                    ctx.Log.Info($"  {c.Kind.ToString().ToLowerInvariant(),-8} {S(c.Variable, 2),-44} {what}");
                }
            }
            if (csvTarget is not null) WriteCsv(ctx, csvTarget, IoLinks.ToCsv(allChanges));
            if (allChanges.Count == 0 && !toStdout) ctx.Log.Success("No IO link changes");
            return new Outcome(allChanges.Count > 0 && ctx.Get(fail) ? ExitCodes.IoLinksChanged : ExitCodes.Ok, result);
        });
        return cmd;
    }
}
