using System.Text;
using System.Text.RegularExpressions;

namespace IECode.Core.St;

/// <param name="Indent">Spaces per level; 0: a tab; null: a tab when the file's first indented line starts with one, else 4 spaces.</param>
public sealed record FormatOptions(int? Indent = null, bool AlignDeclarations = true, bool UppercaseKeywords = true);

/// <summary>The text is the input when there is an error.</summary>
public sealed record FormatResult(string Text, StError? Error = null);

/// <summary>
/// Formatter for Structured Text: indentation, spaces, aligned declarations, keyword case and blank lines. It never joins or
/// splits lines and checks after every run that only whitespace and keyword case changed.
/// Port of <c>extension/src/lang/format.ts</c>: keep both in step (testdata/st-format).
/// </summary>
public static partial class StFormatter
{
    [GeneratedRegex(@"^//\s*iecode:format-off(?![A-Za-z0-9_])", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex OffRx();
    [GeneratedRegex(@"^//\s*iecode:format-on(?![A-Za-z0-9_])", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex OnRx();
    // literals the lexer reads greedily (T#1s:…): what follows them keeps its distance
    [GeneratedRegex(@"^[A-Za-z_]+#.*[A-Za-z]")]
    private static partial Regex Duration();
    [GeneratedRegex(@"^(?:[\^)\]%.]|REF=|[SR]=)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex KnownOp();
    [GeneratedRegex(@"^//==== (METHOD|PROPERTY|GET|SET|ACTION|TRANSITION) ([A-Za-z_][A-Za-z0-9_]*) ====\s*\z|^//---- IMPLEMENTATION(?: \((.*)\))? ----\s*\z")]
    private static partial Regex ViewHeader();
    [GeneratedRegex(@"^(<{7}|={7}|>{7})(?:\s|$)", RegexOptions.Multiline)]
    public static partial Regex ConflictRx();

    private static readonly HashSet<string> CallKeywords = ["__NEW", "__DELETE", "__QUERYINTERFACE", "__QUERYPOINTER", "__ISVALIDREF", "__CATCH", "ARRAY"];
    private static readonly HashSet<string> SpacedOps = [":=", "=>", "<>", "<=", ">=", "**", "+", "-", "*", "/", "<", ">", "=", "&"];
    private static readonly HashSet<string> TypeFollows = [":", "OF", "TO", ")"];

    /// <summary>Lines from an <c>iecode:format-off</c> comment to the <c>format-on</c> comment (or the end), both included.</summary>
    private static List<(int From, int To)> OffRegions(List<Token> toks, int lineCount)
    {
        var regions = new List<(int, int)>();
        var from = -1;
        for (var i = 0; i < toks.Count; i++)
        {
            var t = toks[i];
            if (t.Type != TokenType.Comment || i > 0 && toks[i - 1].EndLine == t.Line) continue;     // only a comment on its own line
            if (from < 0 && OffRx().IsMatch(t.Text)) from = t.Line;
            else if (from >= 0 && OnRx().IsMatch(t.Text)) { regions.Add((from, t.Line)); from = -1; }
        }
        if (from >= 0) regions.Add((from, lineCount - 1));
        return regions;
    }

    private static int LineCount(string s) => s.Count(c => c == '\n') + 1;

    /// <summary>One indent level for a file: the configured one, or what its first indented line uses.</summary>
    public static string IndentUnit(IEnumerable<(string Text, bool Decl)> parts, int? indent)
    {
        if (indent is { } n) return n == 0 ? "\t" : new string(' ', n);
        foreach (var (text, decl) in parts)
        {
            var toks = StStructure.SectionTokens(text, decl);
            var off = OffRegions(toks, LineCount(text));
            for (var i = 0; i < toks.Count; i++)
            {
                var t = toks[i];
                if (t.Col == 0 || i > 0 && toks[i - 1].EndLine == t.Line || off.Any(r => t.Line >= r.From && t.Line <= r.To)) continue;
                return text[t.Offset - t.Col] == '\t' ? "\t" : "    ";
            }
        }
        return "    ";
    }

    private static bool IsWord(char c) => char.IsAsciiLetterOrDigit(c) || c == '_';

    /// <summary>Space between two tokens on one line. <paramref name="before"/>: the token before <paramref name="a"/> (comments skipped), to tell a unary sign.</summary>
    private static bool Spaced(Token a, Token b, Token? before, bool decl)
    {
        string x = a.Text, y = b.Text;
        if (!b.Gap && IsWord(x[^1]) && IsWord(y[0])) return false;     // never split what is written as one word
        if (y == ";" && x == ":") return true;
        if (y is ";" or "," or ")" or "]") return false;
        if (x is "(" or "[") return false;
        if (a.IsTrivia || b.IsTrivia) return true;
        if (a.Type == TokenType.Number && (y is ":" or "." or "..") && Duration().IsMatch(x)) return b.Gap;
        if (x == "#" || y == "#") return b.Gap;
        if ((x is "." or "..") || y == "..") return false;
        if (y == "." && StStructure.EndsOperand(a)) return false;
        if (y == "^") return false;
        if ((x is "+" or "-") && !StStructure.EndsOperand(before)) return y is "+" or "-";   // unary sign
        if (y is "(" or "[") return !(StStructure.EndsOperand(a) || CallKeywords.Contains(a.Kw));
        if (y == ":") return decl;
        if (x is ":" or "," or ";" || SpacedOps.Contains(x) || SpacedOps.Contains(y)) return true;
        bool Known(Token t) => t.Type != TokenType.Op || KnownOp().IsMatch(t.Text);
        return Known(a) && Known(b) || b.Gap;        // a character that is no ST stays as written
    }

    /// <summary>Columns of a declaration line: the colon, the initial value and the trailing comment (-1: none).</summary>
    private sealed record Row(int Colon, int Assign, int Comment);

    private sealed class OutLine(string text)
    {
        public string Text { get; set; } = text;
        public Row? Row { get; set; }
    }

    /// <summary>Pads name, type and trailing comment of adjacent declarations to common columns.</summary>
    private static void Align(List<OutLine> lines)
    {
        for (var i = 0; i < lines.Count; i++)
        {
            if (lines[i].Row is null) continue;
            var end = i;
            while (end < lines.Count && lines[end].Row is not null) end++;
            var rows = lines[i..end].Select(l =>
            {
                var r = l.Row!;
                var body = r.Comment < 0 ? l.Text : l.Text[..r.Comment].TrimEnd();
                return (Line: l, Name: body[..r.Colon].TrimEnd(), Type: body[(r.Colon + 1)..(r.Assign < 0 ? body.Length : r.Assign)].Trim(),
                    Init: r.Assign < 0 ? "" : body[r.Assign..], Comment: r.Comment < 0 ? "" : l.Text[r.Comment..]);
            }).ToList();
            var nameW = rows.Max(r => r.Name.Length);
            var typeW = rows.Where(r => r.Init != "").Select(r => r.Type.Length).DefaultIfEmpty(0).Max();
            var code = rows.Select(r => $"{r.Name.PadRight(nameW)} : {(r.Init != "" ? r.Type.PadRight(typeW) + " " + r.Init : r.Type)}").ToList();
            var codeW = rows.Select((r, k) => r.Comment != "" ? code[k].Length : 0).Max();
            for (var k = 0; k < rows.Count; k++) rows[k].Line.Text = rows[k].Comment != "" ? $"{code[k].PadRight(codeW)} {rows[k].Comment}" : code[k];
            i = end - 1;
        }
    }

    /// <summary>Formats one declaration or implementation (LF line ends).</summary>
    public static FormatResult Format(string code, bool decl, FormatOptions options, string? unit = null)
    {
        unit ??= IndentUnit([(code, decl)], options.Indent);
        FormatResult Fail(string message, int line) => new(code, new StError(message, line));
        if (ConflictRx().Match(code) is { Success: true } conflict) return Fail("unresolved merge conflict", LineCount(code[..conflict.Index]) - 1);
        if (string.IsNullOrWhiteSpace(code)) return new(code.Contains('\n') ? "\n" : "");
        var s = new StStructure(code, decl);
        if (s.Error is not null) return new(code, s.Error);

        var toks = s.Tokens;
        var info = s.Info;
        var src = code.Split('\n');
        var regions = OffRegions(toks, src.Length);
        var lines = new List<OutLine>();
        int lineIndent = 0, stmtIndent = 0;
        Token? prevSig = null, prevSig2 = null;      // the last two tokens that are no comments or pragmas

        // indent level of a line that starts with token i
        int LevelOf(int i)
        {
            var t = toks[i];
            var n = info[i];
            if (n.Role == Role.Trivia)
            {
                var k = i + 1;
                while (k < toks.Count && toks[k].IsTrivia) k++;
                TokenInfo? next = k < toks.Count ? info[k] : null;
                if (next is { Role: Role.Label, Start: true } label) return label.Frame.Own + 1;
                if (!n.Start && next is { Role: Role.Label or Role.LabelEnd }) return stmtIndent;
                // a comment after a statement without its semicolon (a POU header) does not continue it
                if (n.Start || next is null || next.Value.Start) return n.Frame.Own + n.Off;
                return stmtIndent + Math.Max(1, n.Depth);
            }
            if (n.Role == Role.Head) return n.Frame.Own;
            if (n.Start) return n.Frame.Own + n.Off;
            if (n.Role is Role.Label or Role.LabelEnd) return stmtIndent;
            if (t.Text is ")" or "]")
            {
                var closers = 0;
                for (var k = i; k < toks.Count && toks[k].Line == t.Line && (toks[k].Text is ")" or "]"); k++) closers++;
                return stmtIndent + n.Depth - closers;
            }
            return stmtIndent + Math.Max(1, n.Depth);
        }
        string TextOf(Token t)
        {
            if (t.Type is TokenType.Comment or TokenType.Section) return t.Text.StartsWith("//", StringComparison.Ordinal) ? t.Text.TrimEnd(' ', '\t') : t.Text;
            if (!options.UppercaseKeywords) return t.Text;
            if (t.Kw.Length > 0) return t.Kw;
            return decl && t.Type == TokenType.Ident && StLexer.ElementaryTypes.Contains(t.Upper) && prevSig is not null
                && TypeFollows.Contains(prevSig.Kw.Length > 0 ? prevSig.Kw : prevSig.Text) ? t.Upper : t.Text;
        }
        // keeps the statement and block indents up to date, whether the token is printed or inside a format-off region
        void Track(int i, bool first)
        {
            if (first) lineIndent = LevelOf(i);
            if (info[i].Role == Role.Open) info[i].Frame.Own = lineIndent;
            if (info[i].Start && info[i].Role != Role.Trivia) stmtIndent = lineIndent;
            if (!toks[i].IsTrivia) { prevSig2 = prevSig; prevSig = toks[i]; }
        }

        for (var i = 0; i < toks.Count;)
        {
            var prevLine = i > 0 ? toks[i - 1].EndLine : -1;
            if (toks[i].Line - prevLine > 1) lines.Add(new OutLine(""));
            var at = regions.FindIndex(r => r.From == toks[i].Line);
            if (at >= 0)
            {
                var (a, b) = regions[at];
                for (var l = a; l <= b; l++) lines.Add(new OutLine(src[l]));
                for (; i < toks.Count && toks[i].Line <= b; i++) Track(i, i == 0 || toks[i].Line > toks[i - 1].EndLine);
                continue;
            }
            // one output line: every token that starts on the line its predecessor ends on
            var from = i;
            var text = new StringBuilder();
            int colon = -1, assign = -1, comment = -1, depth = 0, semicolons = 0;
            var multi = false;
            Token? lastCode = null;
            for (; i < toks.Count && (i == from || toks[i].Line == toks[i - 1].EndLine); i++)
            {
                var t = toks[i];
                var before = i > 0 && prevSig == toks[i - 1] ? prevSig2 : prevSig;
                var piece = TextOf(t);
                Track(i, i == from);
                if (i == from) for (var l = 0; l < lineIndent; l++) text.Append(unit);
                else if (Spaced(toks[i - 1], t, before, decl)) text.Append(' ');
                if (t.Text is "(" or "[") depth++;
                if (t.Text is ")" or "]") depth--;
                if (depth == 0 && colon < 0 && t.Text == ":") colon = text.Length;
                if (depth == 0 && assign < 0 && (t.Text == ":=" || t.Upper == "REF=")) assign = text.Length;
                var lineComment = t.Type == TokenType.Comment && t.Text.StartsWith("//", StringComparison.Ordinal);
                if (lineComment) comment = text.Length; else lastCode = t;
                if (t.Text == ";") semicolons++;
                if (t.EndLine > t.Line) multi = true;
                text.Append(piece);
            }
            var line = new OutLine(text.ToString());
            if (options.AlignDeclarations && decl && (info[from].Frame.Type is "VAR" or "STRUCT" or "UNION")
                && info[from].Role == Role.None && info[from].Start && !multi && colon > 0 && lastCode?.Text == ";" && semicolons == 1)
                line.Row = new Row(colon, assign, comment);
            lines.Add(line);
        }
        Align(lines);
        // a section keeps its final line break (or its lack of one); blank lines before it go. A format-off region may end in one.
        var endsInRegion = regions.Count > 0 && regions[^1].To == src.Length - 1;
        var result = string.Join('\n', lines.Select(l => l.Text)) + (!endsInRegion && src.Length > 1 && src[^1].Trim(' ', '\t').Length == 0 ? "\n" : "");

        if (result.Split('\n').Any(l => ViewHeader().IsMatch(l))) return Fail("a comment would become a section header of the ST view", 0);
        if (FirstDifference(code, result) is { } changed) return Fail("formatting would change the code (please report this)", changed);
        return new(result);
    }

    /// <summary>Line of the first token that differs in more than keyword case or trailing spaces of a comment; null: same code.</summary>
    public static int? FirstDifference(string before, string after)
    {
        List<Token> a = StLexer.Tokenize(before), b = StLexer.Tokenize(after);
        for (var i = 0; i < Math.Max(a.Count, b.Count); i++)
        {
            if (i >= a.Count || i >= b.Count) return i < a.Count ? a[i].Line : a.Count > 0 ? a[^1].Line : 0;
            Token x = a[i], y = b[i];
            var same = x.Text == y.Text
                || x.Upper == y.Upper && (StStructure.IsKeywordText(x.Upper) || StLexer.ElementaryTypes.Contains(x.Upper))
                || x.Text.StartsWith("//", StringComparison.Ordinal) && x.Text.TrimEnd(' ', '\t') == y.Text;
            if (!same) return x.Line;
        }
        return null;
    }
}
