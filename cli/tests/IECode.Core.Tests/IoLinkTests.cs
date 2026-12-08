using System.Diagnostics;
using IECode.Core.Projects;

namespace IECode.Core.Tests;

public sealed class IoLinkTests : IDisposable
{
    private readonly TempWorkspace _ws = new();
    public void Dispose() => _ws.Dispose();

    private static string Tsproj(string links, string project = "") => $"""
        <?xml version="1.0"?>
        <TcSmProject TcVersion="3.1.4024.66">
          {project}
          <Mappings>
            <OwnerA Name="TIPC^PLC1^PLC1 Instance">
              <OwnerB Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 2 (EL1008)">
        {links}
              </OwnerB>
            </OwnerA>
            <OwnerA Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 3 (EL2008)">
              <OwnerB Name="TIPC^PLC1^PLC1 Instance">
                <Link VarA="Channel 1^Output" VarB="PlcTask Outputs^MAIN.bLamp"/>
              </OwnerB>
            </OwnerA>
          </Mappings>
        </TcSmProject>
        """;

    private const string Old = """
                <Link VarA="PlcTask Inputs^MAIN.bStart" VarB="Channel 1^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.bStop" VarB="Channel 2^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.nInputs" VarB="Channel 3^Input" Size="1" OffsA="8"/>
        """;
    private const string New = """
                <Link VarA="PlcTask Inputs^MAIN.bStart" VarB="Channel 4^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.bReset" VarB="Channel 2^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.nInputs" VarB="Channel 3^Input" Size="1" OffsA="9"/>
        """;

    [Fact]
    public void ExtractsLinksWithIoSideNormalized()
    {
        var links = IoLinks.Extract(Tsproj(Old), "M.tsproj");
        Assert.Equal(4, links.Count);
        var lamp = links.Single(l => l.Variable.EndsWith("MAIN.bLamp"));
        Assert.Equal("TIPC^PLC1^PLC1 Instance^PlcTask Outputs^MAIN.bLamp", lamp.Variable);
        Assert.Equal("TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 3 (EL2008)^Channel 1^Output", lamp.Io);
        Assert.Equal("OffsA=8 Size=1", links.Single(l => l.Variable.EndsWith("nInputs")).AttributeText);
        Assert.Equal("…^Term 3 (EL2008)^Channel 1^Output", IoLinks.Short(lamp.Io));
        Assert.StartsWith("Variable;IO;Attributes;File;Project;Device;BoxPath;Box;BoxType;Channel;Entry;EntryIndex;DataType;Direction;PlcProject;PlcTask;PlcSymbol;Size;OffsVariable;OffsIo\n", IoLinks.ToCsv(links));
        var inputs = links.Single(l => l.Variable.EndsWith("nInputs"));
        Assert.Equal(("1", "8", ""), (inputs.Size, inputs.OffsVariable, inputs.OffsIo));
    }

    [Fact]
    public void SplitsLinksIntoDeviceBoxChannelEntryAndPlcSide()
    {
        var dir = _ws["Split"];
        Directory.CreateDirectory(Path.Combine(dir, "_Config", "IO"));
        File.WriteAllText(Path.Combine(dir, "Sys.tsproj"), """
            <TcSmProject><Project><Io><Device File="Device 1 (EtherCAT).xti"/><Device File="Device 2.xti"/></Io></Project><Mappings>
              <OwnerA Name="TIPC^PLC1^PLC1 Instance"><OwnerB Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 3 (EL2008)">
                <Link VarA="PlcTask Outputs^MAIN.bLamp" VarB="Channel 1^MAIN.bOldName"/>
              </OwnerB></OwnerA>
              <OwnerA Name="TIPC^Machine^PLC1 Instance"><OwnerB Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 4 (EL3102)">
                <Link VarA="PlcTask Inputs^MAIN.bUnder" VarB="AI Standard Channel 1^Status^Underrange"/>
              </OwnerB></OwnerA>
              <OwnerA Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 3 (EL2008)"><OwnerB Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 4 (EL3102)">
                <Link VarA="Channel 1^MAIN.bOldName" VarB="AI Standard Channel 1^Status^Underrange"/>
              </OwnerB></OwnerA>
              <OwnerA Name="TIID^Device 2"><OwnerB Name="TIPC^PLC1^PLC1 Instance">
                <Link VarA="Inputs^Value" VarB="Fast Task Inputs^GVL.nValue" Size="16" OffsA="32" OffsB="8"/>
              </OwnerB></OwnerA>
              <OwnerA Name="TINC^NC-Task 1 SAF^Axes^Axis 1^Drive^Inputs"><OwnerB Name="TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Drive 4 (AX5101)">
                <Link VarA="In^nState1" VarB="AT^Status word"/>
              </OwnerB></OwnerA>
            </Mappings></TcSmProject>
            """);
        // the output terminal's entry carries a linked variable's name; index and type are what stays stable
        File.WriteAllText(Path.Combine(dir, "_Config", "IO", "Device 1 (EtherCAT).xti"), """
            <TcSmItem><Device><Name>Device 1 (EtherCAT)</Name>
              <Box><Name>Term 1 (EK1100)</Name>
                <Box><Name>Term 3 (EL2008)</Name><EtherCAT>
                  <Pdo Name="Channel 1" Index="#x1600" InOut="1"><Entry Name="MAIN.bOldName" Index="#x7000" Sub="#x01"><Type>BIT</Type></Entry></Pdo>
                </EtherCAT></Box>
                <Box><Name>Drive 4 (AX5101)</Name><EtherCAT>
                  <Pdo Name="AT" Index="#x1a00"><Entry Name="Status word" Index="#x6041" Sub="0"><Type>UINT</Type></Entry></Pdo>
                </EtherCAT></Box>
                <Box><Name>Term 4 (EL3102)</Name><EtherCAT>
                  <Pdo Name="AI Standard Channel 1" Index="#x1a00"><Entry Name="Status__Underrange" Index="#x6000" Sub="#x01"><Type>BIT</Type></Entry></Pdo>
                </EtherCAT></Box>
                <Box><Name>Drive 5</Name><EtherCAT>
                  <Pdo Name="TxPdo" Index="#x1a00"><Entry Name="Status word" Index="#x6041"><Type>UINT</Type></Entry></Pdo>
                  <Pdo Name="TxPdo" Index="#x1a10"><Entry Name="Status word" Index="#x6841" Sub="#xGG"><Type>UINT</Type></Entry></Pdo>
                  <Slot><Module><Name>Axis A</Name><PdoIndex>6656</PdoIndex></Module></Slot>
                  <Slot><Module><Name>Axis B</Name><PdoIndex>6672</PdoIndex></Module></Slot>
                </EtherCAT></Box>
              </Box>
            </Device></TcSmItem>
            """);
        File.WriteAllText(Path.Combine(dir, "_Config", "IO", "Device 2.xti"), "<TcSmItem><Device><Name>Device 2</Name></Device></TcSmItem>");

        var snapshot = IoTree.Load(Path.Combine(dir, "Sys.tsproj"), null);
        Assert.Equal(new IoEntry("0x7000:01", "BIT", true), snapshot.Entries["TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Term 3 (EL2008)^Channel 1^MAIN.bOldName"]);
        // two axes of one slotted drive repeat the PDO name: without the module no single index, but the same type;
        // the module path (Axis A^TxPdo^…), which TwinCAT links, is unique (an unreadable Sub gives no index)
        const string drive5 = "TIID^Device 1 (EtherCAT)^Term 1 (EK1100)^Drive 5";
        Assert.Equal(new IoEntry("", "UINT", false), snapshot.Entries[$"{drive5}^TxPdo^Status word"]);
        Assert.Equal(new IoEntry("0x6041:00", "UINT", false), snapshot.Entries[$"{drive5}^Axis A^TxPdo^Status word"]);
        Assert.Equal(new IoEntry("", "UINT", false), snapshot.Entries[$"{drive5}^Axis B^TxPdo^Status word"]);
        var links = IoLinks.Of(snapshot, "Sys.tsproj");

        var lamp = links.Single(l => l.PlcSymbol == "MAIN.bLamp");
        Assert.Equal(("Sys.tsproj", "Device 1 (EtherCAT)", "Term 1 (EK1100)", "Term 3 (EL2008)", "EL2008"), (lamp.Project, lamp.Device, lamp.BoxPath, lamp.Box, lamp.BoxType));
        Assert.Equal(("Channel 1", "MAIN.bOldName", "0x7000:01", "BIT", "output"), (lamp.Channel, lamp.Entry, lamp.EntryIndex, lamp.DataType, lamp.Direction));
        Assert.Equal(("PLC1", "PlcTask"), (lamp.PlcProject, lamp.PlcTask));

        // a device without boxes; the PLC side is OwnerB, so the offsets swap with the sides
        var value = links.Single(l => l.PlcSymbol == "GVL.nValue");
        Assert.Equal(("Device 2", "", "", "Inputs", "Value", "input"), (value.Device, value.BoxPath, value.Box, value.Channel, value.Entry, value.Direction));
        Assert.Equal(("Fast Task", "16", "8", "32", ""), (value.PlcTask, value.Size, value.OffsVariable, value.OffsIo, value.EntryIndex));

        var nc = links.Single(l => l.Variable.StartsWith("TINC^"));
        Assert.Equal(("NC", "NC-Task 1 SAF", "Axes^Axis 1^Drive^Inputs^In^nState1"), (nc.PlcProject, nc.PlcTask, nc.PlcSymbol));
        // a sub-entry stored flat (Status__Underrange); a PLC project renamed after its instance was created
        var under = links.Single(l => l.PlcSymbol == "MAIN.bUnder");
        Assert.Equal(("AI Standard Channel 1", "Status^Underrange", "0x6000:01", "BIT", "input"), (under.Channel, under.Entry, under.EntryIndex, under.DataType, under.Direction));
        Assert.Equal(("Machine", "PlcTask"), (under.PlcProject, under.PlcTask));
        // IO to IO: no PLC point of view
        var safety = links.Single(l => l.Variable.StartsWith("TIID^") && l.Io.StartsWith("TIID^"));
        Assert.Equal(("", "0x6000:01"), (safety.Direction, safety.EntryIndex));
        // an NC.xti without a task name has no task segment
        var noTask = IoLinks.Split(new IoLink("TINC^Axes^Axis 1^Drive^Outputs^Out^nCtrl1", "TIID^Device 1 (EtherCAT)^X", new Dictionary<string, string>(), "f"), snapshot, "p");
        Assert.Equal(("NC", "", "Axes^Axis 1^Drive^Outputs^Out^nCtrl1", "output"), (noTask.PlcProject, noTask.PlcTask, noTask.PlcSymbol, noTask.Direction));
        Assert.Equal(("Term 1 (EK1100)", "Drive 4 (AX5101)", "AX5101", "AT", "Status word", "0x6041:00", "input"), (nc.BoxPath, nc.Box, nc.BoxType, nc.Channel, nc.Entry, nc.EntryIndex, nc.Direction));
    }

    [Fact]
    public void SplitsLinksOfDevicesWrittenIntoTheTsproj()
    {
        // no independent files: the device and its box live in the .tsproj; the YAML levels stay as in the extension
        var snapshot = IoTree.Read("Sys.tsproj", _ => """
            <TcSmProject><Project><Io><Device><Name>D</Name>
              <Box><Name>B (EL1008)</Name><EtherCAT>
                <Pdo Name="Channel 1" Index="#x1a00" InOut="1"><Entry Name="Inputs" Index="#x6000" Sub="#x01"><Type>BIT</Type></Entry></Pdo>
              </EtherCAT></Box>
            </Device></Io></Project><Mappings>
              <OwnerA Name="TIPC^P^P Instance"><OwnerB Name="TIID^D^B (EL1008)">
                <Link VarA="PlcTask Inputs^MAIN.x" VarB="Channel 1^Inputs" Comment="a&#13;b"/>
              </OwnerB></OwnerA></Mappings></TcSmProject>
            """);
        Assert.Empty(snapshot.Boxes);
        var x = Assert.Single(IoLinks.Of(snapshot, "Sys.tsproj"));
        Assert.Equal(("D", "", "B (EL1008)", "Channel 1", "Inputs", "0x6000:01"), (x.Device, x.BoxPath, x.Box, x.Channel, x.Entry, x.EntryIndex));
        // the PLC task says input; it wins over the PDO's InOut
        Assert.Equal("input", x.Direction);
        // a carriage return in a field is quoted, so it cannot split the CSV row
        Assert.Contains("\"Comment=a\rb\"", IoLinks.ToCsv([x]));
    }

    [Fact]
    public void ProjectLabelKeepsProjectsWithTheSameFileNameApart()
    {
        var root = _ws["Labels"];
        var real = Path.Combine(root, "M.Sys", "M", "M.tsproj");
        var sim = Path.Combine(root, "M.Sim", "M", "M.tsproj");
        foreach (var f in new[] { real, sim }) { Directory.CreateDirectory(Path.GetDirectoryName(f)!); File.WriteAllText(f, Tsproj(Old)); }
        Assert.Equal(["M.Sim/M/M.tsproj", "M.Sys/M/M.tsproj"], IoLinks.FindProjects(root).Select(p => IoLinks.ProjectLabel(p, root)));
        Assert.Equal("M.tsproj", IoLinks.ProjectLabel(real, real));
    }

    [Fact]
    public void DiffFindsAddedRemovedMovedChanged()
    {
        var changes = IoLinks.Diff(IoLinks.Extract(Tsproj(Old), "a"), IoLinks.Extract(Tsproj(New), "b"));
        Assert.Equal(["Added MAIN.bReset", "Moved MAIN.bStart", "Removed MAIN.bStop", "Changed MAIN.nInputs"],
            changes.Select(c => $"{c.Kind} {c.Variable.Split('^')[^1]}"));
        Assert.Equal("OffsA=8 Size=1 → OffsA=9 Size=1", changes[3].Details);
        Assert.Empty(IoLinks.Diff(IoLinks.Extract(Tsproj(Old), "a"), IoLinks.Extract(Tsproj(Old), "b")));
    }

    [Fact]
    public void LoadsFromGitHistoryAndWorkingCopyIncludingReferencedXti()
    {
        var dir = _ws["Repo/Sys"];
        // a non-ASCII file name: git quotes it unless asked for -z
        const string device = """<Io><Device File="Gerät 2.xti"/></Io>""";
        Directory.CreateDirectory(Path.Combine(dir, "_Config", "IO"));
        File.WriteAllText(Path.Combine(dir, "Sys.tsproj"), Tsproj(Old, $"<Project>{device}</Project>"));
        // owner names in an .xti are relative to its item ("" = the device itself)
        File.WriteAllText(Path.Combine(dir, "_Config", "IO", "Gerät 2.xti"), """
            <TcSmItem><Device><Name>Device 2</Name></Device><Mappings><OwnerA Name="TIPC^PLC1^PLC1 Instance"><OwnerB Name="">
              <Link VarA="PlcTask Inputs^MAIN.bExtra" VarB="Channel 5^Input"/></OwnerB></OwnerA></Mappings></TcSmItem>
            """);
        File.WriteAllText(Path.Combine(dir, "_Config", "IO", "Old.xti"), Tsproj("""<Link VarA="PlcTask Inputs^MAIN.bOld" VarB="Channel 6^Input"/>"""));
        Git("init", "-q"); Git("add", "-A"); Git("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "one");
        File.WriteAllText(Path.Combine(dir, "Sys.tsproj"), Tsproj(New, $"<Project>{device}</Project>"));

        var head = IoLinks.Load(Path.Combine(dir, "Sys.tsproj"), "HEAD");
        var work = IoLinks.Load(Path.Combine(dir, "Sys.tsproj"), null);
        Assert.Equal(5, head.Count);                                           // 4 in .tsproj + 1 in the referenced .xti
        Assert.Equal(5, work.Count);
        var extra = head.Single(l => l.File == "_Config/IO/Gerät 2.xti");
        Assert.Equal("TIID^Device 2^Channel 5^Input", extra.Io);
        Assert.DoesNotContain(head, l => l.Variable.EndsWith("MAIN.bOld"));    // unreferenced leftover
        Assert.Equal(4, IoLinks.Diff(head, work).Count);
        Assert.Equal([Path.Combine(dir, "Sys.tsproj")], IoLinks.FindProjects(_ws["Repo"]));
    }

    [Fact]
    public void YamlTreeNestsBoxesAndShortensNames()
    {
        var dir = _ws["Yaml"];
        Directory.CreateDirectory(Path.Combine(dir, "_Config", "IO", "Device 1 (EtherCAT)", "B1"));
        File.WriteAllText(Path.Combine(dir, "Sys.tsproj"), """
            <TcSmProject><Project><Io><Device File="Device 1 (EtherCAT).xti"/></Io></Project><Mappings>
              <OwnerA Name="TIPC^PLC1^PLC1 Instance"><OwnerB Name="TIID^Device 1 (EtherCAT)^B1^Term 2 (EL1008)">
                <Link VarA="PlcTask Inputs^MAIN.bStart" VarB="Channel 1^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.bStart2" VarB="Channel 1^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.yes" VarB="Channel 10^Input"/>
                <Link VarA="PlcTask Inputs^MAIN.bNamed" VarB="Channel 2^MAIN.bNamed" Size="1" OffsB="3"/>
              </OwnerB></OwnerA></Mappings></TcSmProject>
            """);
        // the device holds inline boxes; one box is stored in its own file, in a folder per inline box
        File.WriteAllText(Path.Combine(dir, "_Config", "IO", "Device 1 (EtherCAT).xti"), """
            <TcSmItem><Device><Name>Device 1 (EtherCAT)</Name>
              <Box><Name>B1</Name><Box><Name>Term 2 (EL1008)</Name></Box><Box File="Term 9.xti"/></Box>
            </Device></TcSmItem>
            """);
        File.WriteAllText(Path.Combine(dir, "_Config", "IO", "Device 1 (EtherCAT)", "B1", "Term 9.xti"), """
            <TcSmItem><Box><Name>Term 9</Name></Box><Mappings><OwnerA Name="TIPC^PLC1^PLC1 Instance"><OwnerB Name="">
              <Link VarA="PlcTask Outputs^MAIN.bLamp" VarB="Channel 1^Output"/></OwnerB></OwnerA></Mappings></TcSmItem>
            """);
        var snapshot = IoTree.Load(Path.Combine(dir, "Sys.tsproj"), null);
        Assert.Empty(snapshot.Warnings);
        Assert.Equal(string.Join('\n',
            "Device 1 (EtherCAT):",
            "  B1:",
            "    Term 2 (EL1008):",
            "      Channel 1^Input:",
            "        - PLC1^MAIN.bStart",
            "        - PLC1^MAIN.bStart2",
            "      Channel 2: PLC1^MAIN.bNamed [Size=1 OffsIO=3]",
            "      Channel 10^Input: PLC1^MAIN.yes",
            "    Term 9:",
            "      Channel 1^Output: PLC1^MAIN.bLamp",
            ""), IoTree.ToYaml(snapshot));
        Assert.Equal("'yes'", IoTree.YamlScalar("yes"));
        Assert.Equal("-KF2.0 (EK1100)", IoTree.YamlScalar("-KF2.0 (EK1100)"));
        Assert.Equal("'a: it''s'", IoTree.YamlScalar("a: it's"));
    }

    [Fact]
    public void RefusesGitRefsThatLookLikeOptions()
    {
        var dir = _ws["Repo"];
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "a.txt"), "a");
        Git("init", "-q"); Git("add", "-A"); Git("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "one");
        var git = Core.Git.Open(dir);
        var output = Path.Combine(dir, "pwned.txt");
        Assert.Equal(ExitCodes.Usage, Assert.Throws<IECodeException>(() => git.Show($"--output={output}", Path.Combine(dir, "a.txt"))).ExitCode);
        Assert.Throws<IECodeException>(() => git.FilesAt($"--output={output}", dir));
        Assert.False(File.Exists(output));
        Assert.Equal("a", git.Show("HEAD", Path.Combine(dir, "a.txt")));
    }

    private void Git(params string[] args)
    {
        var psi = new ProcessStartInfo("git") { WorkingDirectory = _ws["Repo"], RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        p.WaitForExit();
        Assert.True(p.ExitCode == 0, $"git {string.Join(' ', args)}: {p.StandardError.ReadToEnd()}");
    }
}
