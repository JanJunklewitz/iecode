using System.Text.RegularExpressions;

namespace IECode.Core.St;

/// <summary>A block (IF, CASE, VAR …) of a section.</summary>
public sealed class Frame(string type, int open)
{
    public string Type { get; } = type;
    /// <summary>Index of the opening token; -1 for the section itself.</summary>
    public int Open { get; } = open;
    public bool Header { get; set; }
    public bool Labelled { get; set; }
    public bool HasElse { get; set; }
    /// <summary>Indent level of the line the block opens on (set by the formatter).</summary>
    public int Own { get; set; }
}

/// <summary>Open: starts a block; Mid: ELSE, ELSIF …; Head: THEN, DO, OF; Close: END_…; Label / LabelEnd: CASE label and its colon.</summary>
public enum Role { None, Open, Mod, Mid, Head, Close, Label, LabelEnd, Trivia }

/// <param name="Off">Indent levels of a statement here, relative to the block's own line.</param>
/// <param name="Start">First token of a statement (or of a block, branch, label).</param>
/// <param name="Depth">Open brackets before this token.</param>
public readonly record struct TokenInfo(Role Role, Frame Frame, int Off, bool Start, int Depth);

/// <param name="Line">0-based line in the section.</param>
public sealed record StError(string Message, int Line);

/// <summary>
/// Block structure of one ST section (a declaration or an implementation). The formatter and the code rules both read it.
/// Port of <c>extension/src/lang/structure.ts</c>: keep both in step (testdata/st-format, testdata/st-lint).
/// </summary>
public sealed partial class StStructure
{
    public List<Token> Tokens { get; }
    public List<TokenInfo> Info { get; } = [];
    public StError? Error { get; private set; }

    private static readonly HashSet<string> ExtraKeywords = ["__TRY", "__CATCH", "__FINALLY", "__ENDTRY"];
    public static bool IsKeywordText(string upper) => StLexer.Keywords.Contains(upper) || ExtraKeywords.Contains(upper);
    // keywords of declarations only: in an implementation (or as the name of a variable) they are ordinary names
    private static readonly HashSet<string> DeclOnly = ["ABSTRACT", "FINAL", "INTERNAL", "PRIVATE", "PROTECTED", "PUBLIC", "ACTION", "METHOD", "PROPERTY", "INTERFACE",
        "PROGRAM", "TYPE", "AT", "REF"];
    private static readonly HashSet<string> NameFollow = [",", ":=", ")", ":", ";"];
    private static readonly HashSet<string> VarBlocks = ["VAR", "VAR_INPUT", "VAR_OUTPUT", "VAR_IN_OUT", "VAR_GLOBAL", "VAR_TEMP", "VAR_STAT", "VAR_INST", "VAR_EXTERNAL", "VAR_CONFIG"];
    private static readonly HashSet<string> VarModifiers = ["CONSTANT", "RETAIN", "PERSISTENT"];
    private static readonly HashSet<string> EndPou = ["END_FUNCTION", "END_FUNCTION_BLOCK", "END_INTERFACE", "END_METHOD", "END_PROGRAM", "END_PROPERTY", "END_ACTION"];
    private static readonly HashSet<string> Openers = ["IF", "CASE", "FOR", "WHILE", "REPEAT", "__TRY"];
    private static readonly Dictionary<string, string> Closers = new()
    {
        ["END_IF"] = "IF", ["END_CASE"] = "CASE", ["END_FOR"] = "FOR", ["END_WHILE"] = "WHILE", ["END_REPEAT"] = "REPEAT", ["__ENDTRY"] = "__TRY",
        ["END_VAR"] = "VAR", ["END_STRUCT"] = "STRUCT", ["END_UNION"] = "UNION", ["END_TYPE"] = "TYPE",
    };
    private static readonly Dictionary<string, string[]> Heads = new() { ["THEN"] = ["IF"], ["DO"] = ["FOR", "WHILE"], ["OF"] = ["CASE"] };
    private static readonly Dictionary<string, string[]> Mids = new()
    {
        ["ELSE"] = ["IF", "CASE"], ["ELSIF"] = ["IF"], ["UNTIL"] = ["REPEAT"], ["__CATCH"] = ["__TRY"], ["__FINALLY"] = ["__TRY"],
    };

    [GeneratedRegex(@"^[A-Za-z0-9_.*]+\z")]
    private static partial Regex AddressPart();

    /// <summary>A value ends with this token, so a following + or - is binary and a following ( is a call.</summary>
    public static bool EndsOperand(Token? t) => t is not null && (t.Kw.Length == 0
        ? t.Type is TokenType.Ident or TokenType.Keyword or TokenType.Number or TokenType.String || t.Text is ")" or "]" or "^"
        : t.Kw is "TRUE" or "FALSE" or "THIS" or "SUPER");

    /// <summary>Tokens of a section. What the lexer splits but must stay together (%I*, E_State#Run, `a b`, REF=, S=, R=) is one token.</summary>
    public static List<Token> SectionTokens(string code, bool decl)
    {
        var raw = StLexer.Tokenize(code);
        var result = new List<Token>(raw.Count);
        bool Adjacent(int i) => i < raw.Count && raw[i - 1].End == raw[i].Offset;
        string? TextAt(int i) => i < raw.Count ? raw[i].Text : null;
        Token? prev = null;                          // previous token that is no comment or pragma
        for (var i = 0; i < raw.Count; i++)
        {
            var t = raw[i];
            var last = i;
            var type = t.Type;
            if (t.Text == "`")                       // `quoted name`
            {
                var k = i + 1;
                while (k < raw.Count && raw[k].Text != "`" && raw[k].Line == t.Line) k++;
                if (TextAt(k) == "`" && raw[k].Line == t.Line) { last = k; type = TokenType.Ident; }
            }
            else if (t.Text == "%")
            {
                while (Adjacent(last + 1) && AddressPart().IsMatch(raw[last + 1].Text)) last++;
                if (last > i) type = TokenType.Number;
            }
            else if (t.Type == TokenType.Ident && TextAt(i + 1) == "#" && Adjacent(i + 1))
            {
                while (TextAt(last + 1) == "#" && Adjacent(last + 1) && Adjacent(last + 2) && !raw[last + 2].IsTrivia)
                {
                    last += 2;
                    if ((raw[last].Text is "-" or "+") && Adjacent(last + 1)) last++;
                }
                if (last > i) type = TokenType.Number;
            }
            else if (TextAt(i + 1) == "=" && Adjacent(i + 1) && (t.Upper is "REF" or "S" or "R") && EndsOperand(prev))
            {
                last = i + 1;
                type = TokenType.Op;
            }
            var text = last > i ? code[t.Offset..raw[last].End] : t.Text;
            var tok = new Token
            {
                Type = type, Text = text, Upper = text.ToUpperInvariant(), Offset = t.Offset, Line = t.Line, Col = t.Col,
                Gap = i > 0 && raw[i - 1].End != t.Offset,
                EndLine = t.Line + (t.IsTrivia ? text.Count(ch => ch == '\n') : 0),
            };
            if (last == i && prev?.Text != "." && (t.Type is TokenType.Keyword or TokenType.Ident) && IsKeywordText(t.Upper))
            {
                var n = i + 1;
                while (n < raw.Count && raw[n].IsTrivia) n++;
                var name = DeclOnly.Contains(t.Upper) && (!decl || NameFollow.Contains(TextAt(n) ?? ""));
                if (!name) tok.Kw = t.Upper;
            }
            result.Add(tok);
            if (!tok.IsTrivia) prev = tok;
            i = last;
        }
        return result;
    }

    /// <summary>Why a comment, pragma or string is not terminated, or null.</summary>
    private static string? Unterminated(Token t)
    {
        var s = t.Text;
        bool At(string x, int k) => string.CompareOrdinal(s, k, x, 0, x.Length) == 0;
        if (t.Type == TokenType.Comment && At("(*", 0))
        {
            var depth = 0;
            for (var k = 0; k < s.Length;)
            {
                if (At("(*", k)) { depth++; k += 2; } else if (At("*)", k)) { depth--; k += 2; } else k++;
            }
            return depth != 0 ? "comment is not closed" : null;
        }
        if (t.Type == TokenType.Pragma) return s.EndsWith('}') ? null : "pragma is not closed";
        if (t.Type == TokenType.String)
        {
            var k = 1;
            while (k < s.Length && s[k] != s[0] && s[k] != '\n') k += s[k] == '$' ? 2 : 1;
            return k == s.Length - 1 && s[k] == s[0] ? null : "string is not closed";
        }
        return null;
    }

    /// <summary>A CASE label starts here: only names, numbers, commas, ranges and signs up to a colon.</summary>
    private static bool LabelAhead(List<Token> toks, int i)
    {
        for (var k = i; k < toks.Count; k++)
        {
            var t = toks[k];
            if (t.IsTrivia) continue;
            if (t.Text == ":") return k > i;
            if (t.Kw.Length > 0 && t.Kw is not ("TRUE" or "FALSE")) return false;
            if (t.Type == TokenType.Op && t.Text is not ("," or ".." or "." or "-" or "+")) return false;
        }
        return false;
    }

    public StStructure(string code, bool decl)
    {
        Tokens = SectionTokens(code, decl);
        Scan(decl);
    }

    private void Scan(bool decl)
    {
        var toks = Tokens;
        var root = new Frame("", -1);
        var stack = new Stack<Frame>([root]);
        var brackets = new Stack<string>();
        bool inStmt = false, inLabel = false, catchParen = false;
        int Off()
        {
            var f = stack.Peek();
            return f == root || f.Type == "TYPE" ? 0 : f.Type == "CASE" && f.Labelled && !f.HasElse ? 2 : 1;
        }
        void Fail(string message, Token t) => Error = new StError(message, t.Line);
        void Add(Role role, Frame f, int off, bool start) => Info.Add(new TokenInfo(role, f, off, start, brackets.Count));
        Frame Push(string type, int at)
        {
            var f = new Frame(type, at);
            Info.Add(new TokenInfo(Role.Open, f, Off(), true, 0));
            stack.Push(f);
            return f;
        }

        for (var i = 0; i < toks.Count; i++)
        {
            var t = toks[i];
            if (Unterminated(t) is { } open) { Fail(open, t); return; }
            if (t.IsTrivia) { Add(Role.Trivia, stack.Peek(), Off(), !inStmt); continue; }

            var kw = t.Kw;
            var closes = Closers.GetValueOrDefault(kw);
            var boundary = closes is not null || Mids.ContainsKey(kw) || !decl && (Heads.ContainsKey(kw) || Openers.Contains(kw)) || decl && VarBlocks.Contains(kw);
            if (boundary && brackets.Count > 0) { Fail($"'{brackets.Peek()}' is not closed before {kw}", t); return; }

            if (closes is not null)
            {
                var f = stack.Peek();
                if (f.Type != closes || f.Header) { Fail($"{kw} without {closes}", t); return; }
                Add(Role.Close, f, 0, true);
                stack.Pop();
                inStmt = false;
                continue;
            }
            if (!decl && Openers.Contains(kw))
            {
                if (stack.Peek().Header) { Fail($"{kw} inside the condition of {stack.Peek().Type}", t); return; }
                Push(kw, i).Header = inStmt = kw is not ("REPEAT" or "__TRY");
                continue;
            }
            if (!decl && Mids.TryGetValue(kw, out var midOf))
            {
                var f = stack.Peek();
                if (!midOf.Contains(f.Type) || f.Header || f.HasElse && f.Type != "__TRY") { Fail($"{kw} without {midOf[0]}", t); return; }
                Add(Role.Mid, f, 0, true);
                if (kw == "ELSE") f.HasElse = true;
                f.Header = kw == "ELSIF";
                inStmt = kw is "ELSIF" or "UNTIL";
                catchParen = kw == "__CATCH";
                continue;
            }
            if (!decl && Heads.TryGetValue(kw, out var headOf))
            {
                var f = stack.Peek();
                if (!headOf.Contains(f.Type) || !f.Header) { Fail($"{kw} without {headOf[0]}", t); return; }
                Add(Role.Head, f, 0, false);
                f.Header = inStmt = false;
                continue;
            }
            if (decl && VarBlocks.Contains(kw))
            {
                if (stack.Peek() != root) { Fail($"{kw} inside {stack.Peek().Type}", t); return; }
                var f = Push("VAR", i);
                inStmt = false;
                while (i + 1 < toks.Count && (toks[i + 1].IsTrivia && toks[i + 1].Line == toks[i].Line || VarModifiers.Contains(toks[i + 1].Kw)))
                {
                    i++;
                    if (Unterminated(toks[i]) is { } bad) { Fail(bad, toks[i]); return; }
                    var trivia = toks[i].IsTrivia;
                    Add(trivia ? Role.Trivia : Role.Mod, f, trivia ? 1 : 0, false);
                }
                continue;
            }
            if (decl && (kw is "TYPE" or "STRUCT" or "UNION"))
            {
                var top = stack.Peek();
                if (kw == "TYPE" ? top != root : top.Type != "TYPE" || top.Header) { Fail($"{kw} is not expected here", t); return; }
                Push(kw, i).Header = inStmt = kw == "TYPE";
                continue;
            }
            if (decl && EndPou.Contains(kw)) { Add(Role.None, stack.Peek(), 0, true); inStmt = false; continue; }

            if (t.Text == ";")
            {
                if (brackets.Count > 0) { Fail($"'{brackets.Peek()}' is not closed", t); return; }
                if (stack.Peek().Header) { Fail($"';' inside the header of {stack.Peek().Type}", t); return; }
                Add(Role.None, stack.Peek(), Off(), !inStmt);
                inStmt = inLabel = false;
                continue;
            }
            var start = !inStmt && !catchParen;
            if (start && !decl && stack.Peek() is { Type: "CASE", HasElse: false } c && LabelAhead(toks, i)) { inLabel = true; c.Labelled = true; }
            if (inLabel)
            {
                if (t.Text == ":") { Add(Role.LabelEnd, stack.Peek(), 1, false); inLabel = inStmt = false; continue; }
                Add(Role.Label, stack.Peek(), 1, start);
                inStmt = true;
                continue;
            }
            Add(Role.None, stack.Peek(), Off(), start);
            if (!catchParen) inStmt = true;
            if (t.Text is "(" or "[") brackets.Push(t.Text);
            else if (t.Text is ")" or "]")
            {
                if (!brackets.TryPop(out var b) || b != (t.Text == ")" ? "(" : "[")) { Fail($"'{t.Text}' without an opening bracket", t); return; }
                if (catchParen && brackets.Count == 0) { catchParen = false; inStmt = false; }
            }
            else if (catchParen && brackets.Count == 0) { catchParen = false; inStmt = true; }
            else if (decl && t.Text == ":" && brackets.Count == 0 && stack.Peek() is { Type: "TYPE", Header: true } type) type.Header = inStmt = false;
            else if (!decl && t.Text == ":" && brackets.Count == 0) inStmt = false;      // jump label
        }
        if (brackets.Count > 0) Fail($"'{brackets.Peek()}' is not closed", toks[^1]);
        else if (stack.Count > 1) Fail($"{toks[stack.Peek().Open].Kw} is not closed", toks[stack.Peek().Open]);
    }
}
