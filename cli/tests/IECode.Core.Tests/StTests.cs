using System.Text;
using System.Text.Json;
using IECode.Core.St;

namespace IECode.Core.Tests;

/// <summary>Formatter and lint rules: the fixtures in testdata/ are shared with the VS Code extension, so both sides give the same result.</summary>
public class StTests
{
    private static readonly string TestData = FindTestData();

    private static string FindTestData()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "testdata", "st-format"))) dir = dir.Parent;
        return Path.Combine(dir?.FullName ?? throw new DirectoryNotFoundException("testdata/st-format"), "testdata");
    }

    private static TheoryData<string> Cases(string folder) => [.. Directory.GetDirectories(Path.Combine(TestData, folder)).Select(d => Path.GetFileName(d)!).Order(StringComparer.Ordinal)];
    public static TheoryData<string> FormatCases => Cases("st-format");
    public static TheoryData<string> LintCases => Cases("st-lint");
    private static string Read(params string[] path) => File.ReadAllText(Path.Combine([TestData, .. path])).Replace("\r\n", "\n");

    [Theory, MemberData(nameof(FormatCases))]
    public void Format_fixture(string name)
    {
        var input = Read("st-format", name, "input.st");
        var options = new FormatOptions();
        var decl = false;
        if (File.Exists(Path.Combine(TestData, "st-format", name, "options.json")))
        {
            using var doc = JsonDocument.Parse(Read("st-format", name, "options.json"));
            decl = doc.RootElement.TryGetProperty("decl", out var d) && d.GetBoolean();
            var format = doc.RootElement.EnumerateObject().Where(p => p.Name != "decl").Select(p => $"\"{p.Name}\":{p.Value.GetRawText()}");
            options = IECodeConfig.Parse($"{{\"format\":{{{string.Join(',', format)}}}}}", name).Format;
        }
        var result = StFormatter.Format(input, decl, options);
        if (File.Exists(Path.Combine(TestData, "st-format", name, "error.json")))
        {
            using var doc = JsonDocument.Parse(Read("st-format", name, "error.json"));
            Assert.Equal(new StError(doc.RootElement.GetProperty("message").GetString()!, doc.RootElement.GetProperty("line").GetInt32()), result.Error);
            Assert.Equal(input, result.Text);
            return;
        }
        Assert.Null(result.Error);
        Assert.Equal(Read("st-format", name, "expected.st"), result.Text);
        Assert.Equal(result.Text, StFormatter.Format(result.Text, decl, options).Text);
    }

    private static readonly Dictionary<string, string> Prefixes = new() { ["FUNCTION_BLOCK"] = "FB_", ["FUNCTION"] = "F_", ["PROGRAM"] = "P_" };

    [Theory, MemberData(nameof(LintCases))]
    public void Lint_fixture(string name)
    {
        var file = Directory.GetFiles(Path.Combine(TestData, "st-lint", name), "input.*").Single();
        var xml = File.ReadAllText(file);
        using var doc = JsonDocument.Parse(Read("st-lint", name, "expected.json"));
        static string Text(JsonElement e) => string.Join(' ', e.EnumerateObject().Select(p => p.Value.ToString()));
        var levels = StructureRules.All.Concat(CodeRules.All).ToDictionary(r => r.Id, r => r.Level.ToString().ToLowerInvariant());

        var structure = StructureRules.Check(xml, file, Prefixes);
        Assert.Equal(doc.RootElement.GetProperty("structure").EnumerateArray().Select(Text),
            structure.Select(f => { var at = TcObjectFile.LineOf(xml, f.Offset); return $"{f.Rule} {levels[f.Rule]} {at.Line} {at.Column}"; }));
        if (structure.Any(f => f.Rule is "xml-parse" or "merge-conflict")) return;
        Assert.Equal(doc.RootElement.GetProperty("code").EnumerateArray().Select(Text),
            CodeRules.Check(TcObjectFile.Parse(xml)!.Parts, new FormatOptions()).Select(f =>
                $"{f.Rule} {levels[f.Rule]} {$"{f.Part.Kind} {f.Part.Name}".Trim()} {(f.Part.Decl ? "decl" : "impl")} {f.Line + 1} {f.Col + 1}"));
    }

    private const string Pou = """
        <?xml version="1.0" encoding="utf-8"?>
        <TcPlcObject>
          <POU Name="FB_A" Id="{00000000-0000-0000-0000-000000000001}">
            <Declaration><![CDATA[FUNCTION_BLOCK FB_A
        VAR
            s : STRING := 'a]]]]><![CDATA[>b';
        END_VAR
        ]]></Declaration>
            <Implementation>
              <ST><![CDATA[if a then
        b:=1;
        end_if]]></ST>
            </Implementation>
            <Method Name="M" Id="{00000000-0000-0000-0000-000000000002}">
              <Declaration><![CDATA[METHOD M]]></Declaration>
              <Implementation>
                <ST><![CDATA[a := 1;]]></ST>
              </Implementation>
            </Method>
            <LineIds Name="FB_A">
              <LineId Id="1" Count="2" />
            </LineIds>
            <LineIds Name="FB_A.M">
              <LineId Id="1" Count="0" />
            </LineIds>
          </POU>
        </TcPlcObject>
        """;

    [Fact]
    public void Only_the_changed_code_and_its_line_mapping_change_in_the_file()
    {
        var xml = Pou.ReplaceLineEndings("\r\n");
        var obj = TcObjectFile.Parse(xml)!;
        var (changes, errors) = obj.Format(new FormatOptions());
        Assert.Empty(errors);
        Assert.Equal("main implementation", Assert.Single(changes).Part.Title);
        var expected = xml.Replace("if a then\r\nb:=1;\r\nend_if", "IF a THEN\r\n    b := 1;\r\nEND_IF")
            .Replace("    <LineIds Name=\"FB_A\">\r\n      <LineId Id=\"1\" Count=\"2\" />\r\n    </LineIds>\r\n", "");
        Assert.Equal(expected, obj.With(changes));
        Assert.Empty(TcObjectFile.Parse(expected)!.Format(new FormatOptions()).Changes);
    }

    [Fact]
    public void A_split_CDATA_end_survives_a_change_of_its_section()
    {
        var xml = Pou.ReplaceLineEndings("\n").Replace("    s : STRING", "s:STRING");
        var obj = TcObjectFile.Parse(xml)!;
        var (changes, _) = obj.Format(new FormatOptions());
        Assert.Contains("\n    s : STRING := 'a]]]]><![CDATA[>b';\n", obj.With(changes));
    }

    [Fact]
    public void Positions_are_lines_of_the_file()
    {
        var obj = TcObjectFile.Parse(Pou.ReplaceLineEndings("\r\n"))!;
        var impl = obj.Parts.First(p => !p.Decl);
        Assert.Equal((10, 20), obj.PositionOf(impl, 0, 0));
        Assert.Equal((11, 3), obj.PositionOf(impl, 1, 2));
    }

    [Fact]
    public void Write_keeps_the_BOM_and_refuses_a_file_that_changed()
    {
        using var ws = new TempWorkspace();
        var file = ws.Touch("X.TcPOU");
        File.WriteAllText(file, "äb", new UTF8Encoding(true));
        var (text, bytes) = TcObjectFile.Read(file);
        Assert.Equal("äb", text);
        TcObjectFile.Write(file, bytes, "äbc");
        Assert.Equal([0xEF, 0xBB, 0xBF, .. Encoding.UTF8.GetBytes("äbc")], File.ReadAllBytes(file));
        Assert.Throws<IECodeException>(() => TcObjectFile.Write(file, bytes, "x"));
        Assert.Single(Directory.GetFiles(ws.Root, "*X.TcPOU*"));
    }

    [Fact]
    public void Discover_skips_build_output_and_copied_libraries()
    {
        using var ws = new TempWorkspace();
        foreach (var f in new[] { "p/A.TcPOU", "p/sub/B.tcgvl", "p/_Boot/C.TcPOU", "p/_Libraries/D.TcPOU", "p/.git/E.TcPOU", "p/F.TcVIS", "p/_Common/G.TcDUT" }) ws.Touch(f);
        Assert.Equal(["A.TcPOU", "G.TcDUT", "B.tcgvl"], TcObjectFile.Discover([ws["p"], ws["p/A.TcPOU"]]).Select(Path.GetFileName));
        Assert.Equal(ExitCodes.NotFound, Assert.Throws<IECodeException>(() => TcObjectFile.Discover([ws["nope"]])).ExitCode);
        Assert.Equal(ExitCodes.Usage, Assert.Throws<IECodeException>(() => TcObjectFile.Discover([ws["p/F.TcVIS"]])).ExitCode);
    }

    [Fact]
    public void Config_values_unknown_keys_and_wrong_types()
    {
        var c = IECodeConfig.Parse("""{"format":{"indent":2,"alignDeclarations":false,"x":1},"lint":{"rules":{"empty-branch":"off"},"namingPrefixes":{"GVL":"G_"}}}""", "f");
        Assert.Equal(new FormatOptions(2, false, true), c.Format);
        Assert.Equal(Level.Off, c.Rules["empty-branch"]);
        Assert.Equal("G_", c.NamingPrefixes["GVL"]);
        Assert.Equal(["f: unknown key \"format.x\""], c.Warnings);
        foreach (var bad in new[] { "{", "[]", """{"format":1}""", """{"format":{"indent":0}}""", """{"format":{"indent":"2"}}""", """{"format":{"uppercaseKeywords":"yes"}}""",
            """{"lint":{"rules":{"a":"fatal"}}}""", """{"lint":{"namingPrefixes":{"a":1}}}""" })
            Assert.Equal(ExitCodes.Usage, Assert.Throws<IECodeException>(() => IECodeConfig.Parse(bad, "f")).ExitCode);
    }

    [Fact]
    public void The_nearest_config_applies()
    {
        using var ws = new TempWorkspace();
        ws.Touch("a/b/X.TcPOU");
        File.WriteAllText(ws[".iecode.json"], """{"format":{"indent":2}}""");
        File.WriteAllText(ws["a/.iecode.json"], """{"format":{"indent":"tab"}}""");
        Assert.Equal(2, IECodeConfig.ForFolder(ws.Root).Format.Indent);
        Assert.Equal(0, IECodeConfig.ForFolder(ws["a/b"]).Format.Indent);
    }

    [Fact]
    public void The_check_after_formatting_accepts_only_keyword_case_and_trailing_spaces_of_comments()
    {
        Assert.Null(StFormatter.FirstDifference("if a then // x  \nend_if", "IF a THEN // x\nEND_IF"));
        Assert.Equal(1, StFormatter.FirstDifference("a := b;\nc := d;", "a := b;\nC := d;"));
        Assert.Equal(0, StFormatter.FirstDifference("a := b;", "a := b"));
        Assert.Equal(0, StFormatter.FirstDifference("s := 'a b';", "s := 'a  b';"));
    }
}
