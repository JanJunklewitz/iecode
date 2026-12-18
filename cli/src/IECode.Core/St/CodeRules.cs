using System.Text.RegularExpressions;

namespace IECode.Core.St;

public sealed record LintRule(string Id, Level Level, string Description);

/// <summary>Positions are 0-based within the text of the part.</summary>
public sealed record CodeFinding(string Rule, string Message, TcPart Part, int Line, int Col);

/// <summary>
/// Rules for Structured Text that need only the tokens of one object. Port of <c>extension/src/core/codeRules.ts</c>: keep both in
/// step (testdata/st-lint).
/// </summary>
public static partial class CodeRules
{
    public static readonly IReadOnlyList<LintRule> All =
    [
        new("no-effect-statement", Level.Warning, "A comparison used as a statement (a = b;): := was probably meant"),
        new("unused-variable", Level.Warning, "A VAR or VAR_TEMP of a method or function that is never used"),
        new("real-equality", Level.Warning, "A REAL or LREAL compared with = or <>"),
        new("empty-branch", Level.Info, "A branch or loop without statement or comment"),
        new("empty-statement", Level.Info, "A stray semicolon"),
        new("case-without-else", Level.Hint, "A CASE without ELSE"),
        new("not-formatted", Level.Off, "The formatter would change the section (off by default)"),
    ];

    [GeneratedRegex(@"iecode:ignore\s+([A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex IgnoreRx();
    [GeneratedRegex(@"^(?::=|=>|(?:REF|S|R)=)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex AssignRx();
    [GeneratedRegex(@"^(?:L?REAL#.+|[0-9_]+\.[0-9_]+(?:E[+-]?[0-9]+)?|[0-9_]+E[+-]?[0-9]+)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex RealLiteral();

    private sealed record Variable(Token Tok, string Scope, string Type, bool Located);

    /// <summary>Variables of the VAR blocks of a declaration.</summary>
    private static List<Variable> Variables(StStructure s)
    {
        var result = new List<Variable>();
        var toks = s.Tokens;
        for (var i = 0; i < toks.Count; i++)
        {
            var n = s.Info[i];
            if (!n.Start || n.Role != Role.None || n.Frame.Type != "VAR" || toks[i].Text == ";") continue;
            var names = new List<Token>();
            var located = false;
            var k = i;
            for (; k < toks.Count && toks[k].Text is not (":" or ";"); k++)
            {
                if (toks[k].IsTrivia || toks[k].Text == ",") continue;
                if (toks[k].Kw == "AT") located = true; else if (!located) names.Add(toks[k]);
            }
            if (k >= toks.Count || toks[k].Text != ":") continue;
            var type = new List<string>();
            for (k++; k < toks.Count && toks[k].Text is not (";" or ":="); k++) if (!toks[k].IsTrivia) type.Add(toks[k].Upper);
            result.AddRange(names.Select(t => new Variable(t, toks[n.Frame.Open].Kw, string.Join(' ', type), located)));
        }
        return result;
    }

    private delegate void Report(string rule, Token t, string message);

    private sealed class Body(string what, Frame? frame = null, Token? owner = null)
    {
        public string What { get; } = what;
        public Frame? Frame { get; } = frame;
        public Token? Owner { get; } = owner;
        public int Statements { get; set; }
        public List<Token> Strays { get; } = [];
        public bool Comment { get; set; }
    }

    /// <summary>Empty branches, stray semicolons, CASE without ELSE.</summary>
    private static void CheckBlocks(StStructure s, Report report)
    {
        var toks = s.Tokens;
        var stack = new Stack<Body>([new Body("")]);
        void Finish(Body b)
        {
            // a lone semicolon says "nothing to do here" on purpose
            foreach (var t in b.Strays.Skip(b.Statements > 0 ? 0 : 1)) report("empty-statement", t, "Empty statement: stray semicolon");
            if (b.Owner is not null && b.Statements == 0 && b.Strays.Count == 0 && !b.Comment) report("empty-branch", b.Owner, $"Empty {b.What}: no statement and no comment");
        }
        void End(Frame f) { if (stack.Peek().Frame == f) Finish(stack.Pop()); }
        Token? branch = null, label = null;       // IF, ELSIF, FOR …: where the body after THEN / DO belongs
        var closed = false;                       // the last token closed a block, so a semicolon belongs to it
        for (var i = 0; i < toks.Count; i++)
        {
            var t = toks[i];
            var n = s.Info[i];
            var f = n.Frame;
            if (n.Role == Role.Trivia) { stack.Peek().Comment = true; continue; }
            var afterClose = closed;
            closed = n.Role == Role.Close;
            switch (n.Role)
            {
                case Role.Open:
                    stack.Peek().Statements++;
                    if (f.Type is "REPEAT" or "__TRY") stack.Push(new Body($"{f.Type} block", f, t));
                    break;
                case Role.Mid:
                    End(f);
                    if (t.Kw is "ELSE" or "__CATCH" or "__FINALLY") stack.Push(new Body($"{t.Kw} branch", f, t));
                    break;
                case Role.Head:
                    if (t.Kw != "OF") stack.Push(new Body(t.Kw == "DO" ? $"{f.Type} loop" : $"{branch?.Kw ?? f.Type} branch", f, branch));
                    break;
                case Role.Label:
                    if (n.Start) { End(f); label = t; }
                    break;
                case Role.LabelEnd:
                    stack.Push(new Body("CASE branch", f, label));
                    break;
                case Role.Close:
                    End(f);
                    if (f.Type == "CASE" && !f.HasElse) report("case-without-else", toks[f.Open], "CASE without ELSE: other values are ignored silently");
                    break;
                default:
                    if (!n.Start) break;
                    if (t.Text != ";") stack.Peek().Statements++;
                    else if (!afterClose) stack.Peek().Strays.Add(t);
                    break;
            }
            if (t.Kw == "ELSIF" && n.Role == Role.Mid || n.Role == Role.Open) branch = t;
        }
        while (stack.TryPop(out var b)) Finish(b);
    }

    /// <summary><c>a = b;</c></summary>
    private static void CheckNoEffect(StStructure s, Report report)
    {
        var toks = s.Tokens;
        for (var i = 0; i < toks.Count; i++)
        {
            if (!s.Info[i].Start || s.Info[i].Role != Role.None || toks[i].Text == ";") continue;
            Token? compare = null;
            var assigns = false;
            for (var k = i; k < toks.Count && toks[k].Text != ";" && (k == i || !s.Info[k].Start); k++)
            {
                if (s.Info[k].Depth > 0 || toks[k].IsTrivia) continue;
                if (AssignRx().IsMatch(toks[k].Text)) assigns = true;
                else if (toks[k].Text == "=") compare ??= toks[k];
            }
            if (compare is not null && !assigns) report("no-effect-statement", compare, "This comparison has no effect. Use := to assign");
        }
    }

    private static void CheckRealEquality(StStructure s, Dictionary<string, string> types, Report report)
    {
        var toks = s.Tokens.Where(t => !t.IsTrivia).ToList();
        Token? At(int i) => i >= 0 && i < toks.Count ? toks[i] : null;
        bool IsReal(Token? t) => t is not null && (RealLiteral().IsMatch(t.Text) || t.Kw.Length == 0 && types.GetValueOrDefault(t.Upper) is "REAL" or "LREAL");
        for (var i = 1; i < toks.Count; i++)
        {
            if (toks[i].Text is not ("=" or "<>")) continue;
            var left = At(i - 2)?.Text == "." ? null : toks[i - 1];
            var k = At(i + 1)?.Text is "-" or "+" ? i + 2 : i + 1;
            var right = At(k + 1)?.Text is "." or "(" or "[" or "^" ? null : At(k);
            if ((IsReal(left) ? left : IsReal(right) ? right : null) is { } hit)
                report("real-equality", toks[i], $"REAL value {hit.Text} compared with {toks[i].Text}: compare with a tolerance instead");
        }
    }

    /// <summary>The rules for all sections of one object. With <paramref name="format"/>, <c>not-formatted</c> is checked too.</summary>
    public static List<CodeFinding> Check(IReadOnlyList<TcPart> parts, FormatOptions? format = null)
    {
        var result = new List<CodeFinding>();
        var usable = parts.Where(p => p.St && !StFormatter.ConflictRx().IsMatch(p.Text)).ToList();
        var decls = new Dictionary<TcPart, StStructure>(ReferenceEqualityComparer.Instance);
        foreach (var p in usable.Where(p => p.Decl)) if (new StStructure(p.Text, true) is { Error: null } s) decls[p] = s;
        TcPart? Sibling(TcPart p, bool decl) => usable.Find(x => x.Decl == decl && x.Kind == p.Kind && x.Name == p.Name);
        var main = usable.Find(p => p.Decl && p.Kind == "MAIN");
        var unit = format is null ? null : StFormatter.IndentUnit(parts.Where(p => p.St).Select(p => (p.Text, p.Decl)), format.Indent);

        foreach (var p in usable)
        {
            var ignored = new HashSet<(int Line, string Rule)>();
            var found = new List<CodeFinding>();
            var all = StStructure.SectionTokens(p.Text, p.Decl);
            for (var i = 0; i < all.Count; i++)
            {
                var t = all[i];
                if (t.Type != TokenType.Comment) continue;
                var alone = i == 0 || all[i - 1].EndLine != t.Line;
                foreach (Match m in IgnoreRx().Matches(t.Text))
                    foreach (var rule in m.Groups[1].Value.ToLowerInvariant().Split(',', StringSplitOptions.TrimEntries))
                    {
                        ignored.Add((t.EndLine, rule));
                        if (alone) ignored.Add((t.EndLine + 1, rule));
                    }
            }
            void Add(string rule, string message, int line, int col) { if (!ignored.Contains((line, rule))) found.Add(new(rule, message, p, line, col)); }
            void Report(string rule, Token t, string message) => Add(rule, message, t.Line, t.Col);

            if (format is not null && StFormatter.Format(p.Text, p.Decl, format, unit) is { Error: null } r && r.Text != p.Text)
            {
                string[] a = p.Text.Split('\n'), b = r.Text.Split('\n');
                var line = 0;
                while (line < a.Length - 1 && line < b.Length && a[line] == b[line]) line++;
                Add("not-formatted", "Not formatted", line, 0);
            }
            if (p.Decl)
            {
                var isFunction = p.Kind == "MAIN" && decls.TryGetValue(p, out var d) && d.Tokens.Find(t => !t.IsTrivia)?.Kw == "FUNCTION";
                if (decls.TryGetValue(p, out var s) && Sibling(p, false) is { } impl && (p.Kind == "METHOD" || isFunction))
                {
                    var uses = s.Tokens.Concat(StStructure.SectionTokens(impl.Text, false)).Where(t => t.Kw.Length == 0).CountBy(t => t.Upper).ToDictionary();
                    foreach (var v in Variables(s))
                        if (v.Scope is "VAR" or "VAR_TEMP" && !v.Located && uses.GetValueOrDefault(v.Tok.Upper) == 1)
                            Report("unused-variable", v.Tok, $"{v.Tok.Text} is never used");
                }
            }
            else if (new StStructure(p.Text, false) is { Error: null } s)
            {
                var types = new Dictionary<string, string>();
                foreach (var d in new[] { main, Sibling(p, true) })
                    if (d is not null && decls.TryGetValue(d, out var ds)) foreach (var v in Variables(ds)) types[v.Tok.Upper] = v.Type;
                CheckBlocks(s, Report);
                CheckNoEffect(s, Report);
                CheckRealEquality(s, types, Report);
            }
            result.AddRange(found.OrderBy(f => f.Line).ThenBy(f => f.Col).ThenBy(f => f.Rule, StringComparer.Ordinal));
        }
        return result;
    }
}
