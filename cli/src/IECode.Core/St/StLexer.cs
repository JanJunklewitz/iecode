using System.Text.RegularExpressions;

namespace IECode.Core.St;

public enum TokenType { Ident, Keyword, Number, String, Comment, Pragma, Op, Section }

/// <summary>A token of Structured Text. Positions are 0-based.</summary>
public sealed class Token
{
    public required TokenType Type { get; set; }
    public required string Text { get; set; }
    /// <summary>Upper-case text (ST is case-insensitive).</summary>
    public required string Upper { get; set; }
    public required int Offset { get; init; }
    public required int Line { get; init; }
    public required int Col { get; init; }

    /// <summary>Keyword (upper case) when the token is used as one here, else "". Set by <see cref="StStructure"/>.</summary>
    public string Kw { get; set; } = "";
    /// <summary>Whitespace between this token and the previous one on the same line.</summary>
    public bool Gap { get; set; }
    /// <summary>Line the token ends on (comments and pragmas can span lines).</summary>
    public int EndLine { get; set; }

    public int End => Offset + Text.Length;
    /// <summary>A comment or pragma: no code.</summary>
    public bool IsTrivia => Type is TokenType.Comment or TokenType.Pragma or TokenType.Section;
}

/// <summary>Tokenizer for Structured Text. Port of <c>extension/src/lang/lexer.ts</c>: keep both in step.</summary>
public static partial class StLexer
{
    private static HashSet<string> Words(string s) => [.. s.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)];

    public static readonly HashSet<string> Keywords = Words("""
        ABSTRACT ACTION AND AND_THEN ARRAY AT BY CASE CONSTANT CONTINUE DO ELSE ELSIF END_ACTION END_CASE END_FOR
        END_FUNCTION END_FUNCTION_BLOCK END_IF END_INTERFACE END_METHOD END_PROGRAM END_PROPERTY END_REPEAT END_STRUCT
        END_TYPE END_UNION END_VAR END_WHILE EXIT EXTENDS FALSE FINAL FOR FUNCTION FUNCTION_BLOCK IF IMPLEMENTS INTERFACE
        INTERNAL JMP METHOD MOD NOT OF OR OR_ELSE PERSISTENT POINTER PRIVATE PROGRAM PROPERTY PROTECTED PUBLIC REF REFERENCE
        REPEAT RETAIN RETURN STRUCT SUPER THEN THIS TO TRUE TYPE UNION UNTIL VAR VAR_CONFIG VAR_EXTERNAL VAR_GLOBAL VAR_INPUT
        VAR_INST VAR_IN_OUT VAR_OUTPUT VAR_STAT VAR_TEMP WHILE XOR __NEW __DELETE __QUERYINTERFACE __QUERYPOINTER __ISVALIDREF
        """);

    public static readonly HashSet<string> ElementaryTypes = Words("""
        BOOL BYTE WORD DWORD LWORD SINT USINT INT UINT DINT UDINT LINT ULINT REAL LREAL TIME LTIME DATE LDATE TIME_OF_DAY TOD
        LTOD DATE_AND_TIME DT LDT STRING WSTRING ANY ANY_NUM ANY_INT ANY_REAL ANY_BIT ANY_STRING ANY_DATE XINT UXINT XWORD
        PVOID HRESULT BIT
        """);

    [GeneratedRegex(@"\G[A-Za-z_][A-Za-z0-9_]*")]
    private static partial Regex Ident();
    // time / date literals first (T#1s would otherwise lex as the typed integer T#1)
    [GeneratedRegex(@"\G(?:(?:(?:LTIME|TIME|LTOD|TOD|TIME_OF_DAY|LDATE|DATE|LDT|DT|DATE_AND_TIME|LT|T|D)#[A-Za-z0-9_:.+-]+)|(?:(?:[A-Za-z_]+#)?(?:2#[01_]+|8#[0-7_]+|16#[0-9A-Fa-f_]+|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9]+)?)))",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Number();
    [GeneratedRegex(@"^[A-Za-z_]+#")]
    private static partial Regex Typed();
    private static readonly string[] Ops = [":=", "=>", "<>", "<=", ">=", "..", "**", "^", "(", ")", "[", "]", ",", ";", ":", ".", "+", "-", "*", "/", "<", ">", "=", "&", "#"];

    /// <summary>All tokens, comments and pragmas included.</summary>
    public static List<Token> Tokenize(string src)
    {
        var tokens = new List<Token>();
        int i = 0, line = 0, lineStart = 0;
        bool At(string s, int k) => string.CompareOrdinal(src, k, s, 0, s.Length) == 0;
        void Push(TokenType type, string text, int at) => tokens.Add(new Token
        {
            Type = type, Text = text, Upper = type is TokenType.Ident or TokenType.Keyword ? text.ToUpperInvariant() : text,
            Offset = at, Line = line, Col = at - lineStart,
        });
        void AdvanceLines(int from, int to)
        {
            for (var k = from; k < to; k++) if (src[k] == '\n') { line++; lineStart = k + 1; }
        }
        while (i < src.Length)
        {
            var c = src[i];
            if (c == '\n') { line++; lineStart = ++i; continue; }
            if (c is ' ' or '\t' or '\r') { i++; continue; }
            var start = i;
            if (At("//", i))
            {
                var end = src.IndexOf('\n', i);
                var stop = end < 0 ? src.Length : end;
                Push(At("//==== ", i) || At("//---- ", i) ? TokenType.Section : TokenType.Comment, src[i..stop], start);
                i = stop;
                continue;
            }
            if (At("(*", i))
            {
                // TwinCAT allows nested block comments
                int depth = 0, k = i;
                while (k < src.Length)
                {
                    if (At("(*", k)) { depth++; k += 2; }
                    else if (At("*)", k)) { depth--; k += 2; if (depth == 0) break; }
                    else k++;
                }
                Push(TokenType.Comment, src[i..k], start);
                AdvanceLines(i, k);
                i = k;
                continue;
            }
            if (c == '{')
            {
                var k = src.IndexOf('}', i);
                var stop = k < 0 ? src.Length : k + 1;
                Push(TokenType.Pragma, src[i..stop], start);
                AdvanceLines(i, stop);
                i = stop;
                continue;
            }
            if (c is '\'' or '"')
            {
                var k = i + 1;
                while (k < src.Length && src[k] != c && src[k] != '\n') k += src[k] == '$' ? 2 : 1;
                Push(TokenType.String, src[i..Math.Min(k + 1, src.Length)], start);
                i = k + 1;
                continue;
            }
            if (char.IsAsciiDigit(c) || Typed().IsMatch(src.AsSpan(i, Math.Min(12, src.Length - i))))
            {
                var num = Number().Match(src, i);
                if (num.Success && num.Length > 0)
                {
                    Push(TokenType.Number, num.Value, start);
                    i += num.Length;
                    continue;
                }
            }
            var id = Ident().Match(src, i);
            if (id.Success)
            {
                Push(Keywords.Contains(id.Value.ToUpperInvariant()) ? TokenType.Keyword : TokenType.Ident, id.Value, start);
                i += id.Length;
                continue;
            }
            var op = Ops.FirstOrDefault(o => At(o, i)) ?? c.ToString();
            Push(TokenType.Op, op, start);
            i += op.Length;
        }
        return tokens;
    }
}
