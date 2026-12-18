// Runs inside the VS Code extension host (see scripts/e2e.sh).
import * as vscode from 'vscode';
import * as assert from 'assert';
import { promises as fs } from 'fs';
import { join } from 'path';

export async function run(): Promise<void> {
  const ws = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const path = join(ws, 'FB_Motor.TcPOU');
  const before = await fs.readFile(path, 'utf8');

  // opening the XML file from "the explorer" must redirect to the ST view
  await vscode.window.showTextDocument(vscode.Uri.file(path));
  await new Promise(r => setTimeout(r, 1500));
  const ed = vscode.window.activeTextEditor!;
  assert.equal(ed.document.uri.scheme, 'iecode', 'redirected to ST view');
  assert.equal(ed.document.languageId, 'twincat-st');
  assert.ok(!ed.document.getText().includes('CDATA'));

  const syms = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', ed.document.uri);
  assert.deepEqual(syms.map(s => s.name), ['FB_Motor', 'Start', 'Speed', 'Speed.get', 'Reset', 'Diagram']);

  const text = ed.document.getText();
  const at = text.indexOf('Start := TRUE;');
  await ed.edit(b => b.replace(new vscode.Range(ed.document.positionAt(at), ed.document.positionAt(at + 14)), 'Start := bRunning;'));
  assert.ok(await ed.document.save(), 'saved');
  const after = await fs.readFile(path, 'utf8');
  assert.ok(after.includes('Start := bRunning;]]></ST>'));
  assert.equal(after.replace('Start := bRunning;', 'Start := TRUE;').replace(/    <LineIds Name="FB_Motor.Start">\r\n.*\r\n    <\/LineIds>\r\n/, ''),
    before.replace(/    <LineIds Name="FB_Motor.Start">\r\n.*\r\n    <\/LineIds>\r\n/, ''), 'only the method body changed');

  // invalid view must fail to save and leave the file untouched
  await ed.edit(b => b.insert(new vscode.Position(ed.document.lineCount, 0), '//==== GET Nope ====\n'));
  const ok = await ed.document.save();
  assert.equal(ok, false, 'invalid save rejected');
  assert.equal(await fs.readFile(path, 'utf8'), after);
  await vscode.commands.executeCommand('workbench.action.files.revert');

  // external change (e.g. TwinCAT XAE saved) reloads the view
  await fs.writeFile(path, after.replace('bEnable := TRUE;', 'bEnable := FALSE;'));
  await new Promise(r => setTimeout(r, 2500));
  assert.ok(vscode.window.activeTextEditor!.document.getText().includes('bEnable := FALSE;'), 'reloaded after external change');
  // Format Document on the ST view, saved into the XML; the code rules report the comparison used as a statement
  const fdoc = vscode.window.activeTextEditor!.document;
  await vscode.window.activeTextEditor!.edit(b => b.insert(fdoc.positionAt(fdoc.getText().indexOf('bEnable := FALSE;')), 'if bEnable then\nbEnable=fSpeed>1.0;end_if\n'));
  // not editor.action.formatDocument: it does nothing while the window has no focus
  const fmt = new vscode.WorkspaceEdit();
  fmt.set(fdoc.uri, await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', fdoc.uri, { tabSize: 4, insertSpaces: true }));
  assert.ok(await vscode.workspace.applyEdit(fmt), 'format edits applied');
  assert.ok(fdoc.getText().includes('IF bEnable THEN\n    bEnable = fSpeed > 1.0; END_IF\n'.replace(/\n/g, fdoc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n')), 'document formatted');
  assert.ok(await fdoc.save(), 'formatted view saved');
  assert.ok((await fs.readFile(path, 'utf8')).includes('bEnable = fSpeed > 1.0; END_IF'), 'formatted code is in the XML');
  await new Promise(r => setTimeout(r, 1500));
  assert.ok(vscode.languages.getDiagnostics(fdoc.uri).some(d => d.code === 'no-effect-statement'), 'code rule reported');
  // project tree: the workspace model finds the fixture solutions and loose library project
  const model = await vscode.commands.executeCommand<{ units: { id: string; group: string }[] }>('iecode.refresh');
  assert.deepEqual(model.units.map(u => `${u.group}:${u.id}`).sort(),
    ['application:MachineX/PLC1', 'library:Logging', 'library:Tc3_MotorLib/MotorLib'], 'workspace model');

  // language features on the ST view: definition of a method call, hover, completion after '.'
  const main = vscode.Uri.file(join(ws, 'ws/apps/MachineX/MachineX/PLC1/POUs/MAIN.TcPOU')).with({ scheme: 'iecode' });
  const mainDoc = await vscode.workspace.openTextDocument(main);
  await vscode.window.showTextDocument(mainDoc);
  await new Promise(r => setTimeout(r, 1500));
  const callAt = mainDoc.positionAt(mainDoc.getText().indexOf('fbMotor(') + 2);
  const defs = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', main, callAt);
  assert.equal(defs.length, 1, 'definition found');
  assert.equal(mainDoc.lineAt(defs[0].range.start.line).text.trim(), 'fbMotor : FB_Motor;');
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', main, callAt);
  assert.match(String((hovers[0].contents[0] as vscode.MarkdownString).value), /fbMotor : FB_Motor/);

  // compare as ST: the HEAD version (before the edit above) is shown without XML
  const rev = await vscode.workspace.openTextDocument(vscode.Uri.file(path).with({ scheme: 'iecode-rev', query: 'ref=HEAD&label=HEAD' }));
  assert.ok(rev.getText().includes('Start := TRUE;') && !rev.getText().includes('CDATA'), 'HEAD shown as ST');
  await vscode.commands.executeCommand('iecode.compareWithHead', vscode.Uri.file(path));

  // the diff switches to the raw XML and back, without being redirected to ST again
  const activeDiff = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
  const sideText = async (u: vscode.Uri) => (await vscode.workspace.openTextDocument(u)).getText();
  await vscode.commands.executeCommand('iecode.showRawDiff');
  await new Promise(r => setTimeout(r, 1500));
  const raw = activeDiff();
  assert.deepEqual([raw.original.scheme, raw.modified.scheme], ['iecode-raw', 'iecode-raw'], 'raw diff stays raw');
  assert.ok((await sideText(raw.original)).includes('Start := TRUE;'), 'raw original is the HEAD XML');
  assert.ok((await sideText(raw.modified)).includes('CDATA'), 'raw modified is the working copy XML');
  assert.match(vscode.window.tabGroups.activeTabGroup.activeTab!.label, /\(XML\)/);
  await vscode.commands.executeCommand('iecode.showViewDiff');
  await new Promise(r => setTimeout(r, 1500));
  const back = activeDiff();
  assert.deepEqual([back.original.scheme, back.modified.scheme], ['iecode-rev', 'iecode'], 'switched back to the ST diff');
  assert.ok(!vscode.window.tabGroups.all.some(g => g.tabs.some(t => t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === 'iecode-raw')), 'raw tab replaced');

  // tasks and global image pools open in their editor and read their real file format
  for (const [file, xml] of [['E2E.TcTTO', '<TcPlcObject><Task Name="E2E" Id="{a}"><CycleTime>10000</CycleTime><Priority>1</Priority></Task></TcPlcObject>'],
    ['E2EPool.TcGIPO', '<TcPlcObject><GlobalImagePool Name="E2EPool" Id="{a}"><XmlArchive><Data><o></o></Data></XmlArchive></GlobalImagePool></TcPlcObject>']]) {
    const f = join(ws, file);
    await fs.writeFile(f, xml);
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(f));
    await new Promise(r => setTimeout(r, 1500));
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab!;
    assert.ok(tab.input instanceof vscode.TabInputCustom && tab.input.viewType === 'iecode.plcArchiveEditor', `${file} opens in the editor`);
    await vscode.window.tabGroups.close(tab);
    await fs.rm(f);
  }

  // a diff from the Source Control view (git: ↔ file:) is replaced by the ST diff
  // the git extension opens the repository some time after start (slower on Windows); wait for it and for the redirect
  const until = async <T>(get: () => T | undefined | Promise<T | undefined>, ms = 15000): Promise<T | undefined> => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 250))) { const v = await get(); if (v) return v; }
    return undefined;
  };
  const stDiff = () => until(() => {
    const t = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return t instanceof vscode.TabInputTextDiff && t.original.scheme === 'iecode-src' ? t : undefined;
  });
  type GitApi = { repositories: { status(): Promise<void>; state: { workingTreeChanges: { uri: vscode.Uri }[] } }[]; toGitUri(uri: vscode.Uri, ref: string): vscode.Uri };
  const gitApi = (await vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>('vscode.git')!.activate()).getAPI(1);
  // the nested conflict repo may be detected too, so search all repositories
  // the git extension only refreshes after a file change while its window has focus, and this window may be behind another app: ask for the status
  const change = await until(async () => {
    await Promise.all(gitApi.repositories.map(r => r.status()));
    return gitApi.repositories.flatMap(r => r.state.workingTreeChanges).find(c => c.uri.path.endsWith('/FB_Motor.TcPOU'));
  });
  assert.ok(change, 'git sees the changed file');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  // what clicking the file in the Source Control view opens (git.openChange finds no resource on Windows: c: vs C:)
  await vscode.commands.executeCommand('vscode.diff', gitApi.toGitUri(change.uri, 'HEAD'), change.uri, 'FB_Motor.TcPOU (Working Tree)');
  const scm = await stDiff();
  assert.ok(scm instanceof vscode.TabInputTextDiff, 'SCM diff open');
  assert.deepEqual([scm.original.scheme, scm.modified.scheme], ['iecode-src', 'iecode'], 'SCM diff redirected to ST');
  const left = await vscode.workspace.openTextDocument(scm.original);
  assert.ok(left.getText().includes('Start := TRUE;') && !left.getText().includes('CDATA'), 'SCM diff original shown as ST');

  // a diff from a scheme with only a content provider and no file system (like git-graph: of the Git Graph extension)
  const graphXml = before.replace('Start := TRUE;', 'Start := bGraph;');
  const graph = vscode.workspace.registerTextDocumentContentProvider('e2e-graph', { provideTextDocumentContent: () => graphXml });
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(path).with({ scheme: 'e2e-graph' }), vscode.Uri.file(path), 'Git Graph diff');
  const graphTab = await stDiff();
  assert.ok(graphTab instanceof vscode.TabInputTextDiff, 'Git Graph diff open');
  assert.deepEqual([graphTab.original.scheme, graphTab.modified.scheme], ['iecode-src', 'iecode'], 'Git Graph diff redirected to ST');
  const graphLeft = (await vscode.workspace.openTextDocument(graphTab.original)).getText();
  assert.ok(graphLeft.includes('Start := bGraph;') && !graphLeft.includes('CDATA'), 'content-provider-only side shown as ST');
  graph.dispose();

  // IO links of the fixture project
  const { linksAt } = await import('../../src/core/iohistory');
  const links = await linksAt(join(ws, 'ws/apps/MachineX/MachineX/MachineX.tsproj'), undefined);
  assert.equal(links.length, 2);
  const changes = (await import('../../src/core/iolinks')).diffLinks(await linksAt(join(ws, 'ws/apps/MachineX/MachineX/MachineX.tsproj'), 'HEAD'), links);
  assert.equal(changes.length, 0, 'no IO link changes since HEAD');
  await vscode.commands.executeCommand('iecode.ioLinks');
  // context menu of a .tsproj: IO links of HEAD and the working copy as YAML in the diff editor
  await vscode.commands.executeCommand('iecode.ioLinksDiff', vscode.Uri.file(join(ws, 'ws/apps/MachineX/MachineX/MachineX.tsproj')));
  const io = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  assert.ok(io instanceof vscode.TabInputTextDiff && io.modified.scheme === 'iecode-io', 'IO links YAML diff open');
  const yaml = await vscode.workspace.openTextDocument(io.modified);
  assert.match(yaml.getText(), /^# IO links of MachineX\.tsproj \(working copy\): 2 link\(s\)\n/, 'YAML of the working copy');
  assert.equal(yaml.languageId, 'yaml');

  // ADS interface from the source code (no build output in the fixture)
  const ads = await import('../../src/core/adsinterface');
  const plc = await (await import('../../src/core/projects')).loadPlcProject(join(ws, 'ws/apps/MachineX/MachineX/PLC1/PLC1.plcproj'));
  assert.ok((await ads.fromSourceAt(plc, undefined)).symbols.some(s => s.name === 'MAIN.fbMotor'), 'MAIN.fbMotor from source');
  await vscode.commands.executeCommand('iecode.adsInterface');

  // visualizations: the visual editor opens by default, the YAML summary follows unsaved edits, compare shows YAML
  const visPath = join(ws, 'VI_Demo.TcVIS');
  const visUri = vscode.Uri.file(visPath);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.open', visUri);
  const visTab = await until(() => { const t = vscode.window.tabGroups.activeTabGroup.activeTab?.input; return t instanceof vscode.TabInputCustom ? t : undefined; });
  assert.ok(visTab instanceof vscode.TabInputCustom && visTab.viewType === 'iecode.visuEditor', 'visual editor opens for .TcVIS');
  const visDoc = await vscode.workspace.openTextDocument(visUri);
  const tcvis = await import('../../src/core/tcvis');
  const moved = tcvis.applyEdits(visDoc.getText(), [{ element: 'aaaaaaaa-0000-0000-0000-000000000001', member: tcvis.propertyId('m_StaticPosition.iX'), value: '77' }]);
  const we = new vscode.WorkspaceEdit();
  we.replace(visUri, new vscode.Range(0, 0, visDoc.lineCount, 0), moved);
  await vscode.workspace.applyEdit(we);
  await vscode.commands.executeCommand('iecode.openVisuText', visUri);
  const summary = vscode.window.activeTextEditor!.document;
  assert.equal(summary.languageId, 'yaml');
  assert.match(summary.getText(), /at: \[77, 20\]/, 'summary shows the unsaved edit');
  await visDoc.save();
  await vscode.commands.executeCommand('iecode.compareWithHead', visUri);
  const visDiff = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  assert.ok(visDiff instanceof vscode.TabInputTextDiff && visDiff.original.scheme === 'iecode-rev', 'visualization compare open');
  const visLeft = await vscode.workspace.openTextDocument(visDiff.original);
  const visRight = await vscode.workspace.openTextDocument(visDiff.modified);
  assert.match(visLeft.getText(), /at: \[10, 20\]/, 'HEAD as YAML');
  assert.match(visRight.getText(), /at: \[77, 20\]/, 'working copy as YAML');
  assert.equal(visLeft.languageId, 'yaml');
  // a diff of two versions (Source Control, Git Graph) shows both as YAML instead of XML
  const visOld = vscode.workspace.registerTextDocumentContentProvider('e2e-vis', { provideTextDocumentContent: () => tcvis.applyEdits(moved, [{ element: 'aaaaaaaa-0000-0000-0000-000000000001', member: tcvis.propertyId('m_StaticPosition.iX'), value: '5' }]) });
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.diff', visUri.with({ scheme: 'e2e-vis' }), visUri, 'VI_Demo.TcVIS (Working Tree)');
  const visScm = await until(() => { const t = vscode.window.tabGroups.activeTabGroup.activeTab?.input; return t instanceof vscode.TabInputTextDiff && t.original.scheme === 'iecode-src' ? t : undefined; });
  assert.ok(visScm, 'visualization diff redirected');
  assert.match((await vscode.workspace.openTextDocument(visScm.original)).getText(), /at: \[5, 20\]/);
  assert.match((await vscode.workspace.openTextDocument(visScm.modified)).getText(), /at: \[77, 20\]/);
  visOld.dispose();

  // merge conflict (nested repo from scripts/conflict-repo.sh): auto-resolve the XML, resolve the code conflict in the ST view
  const cPath = join(ws, 'conflict/FB_Motor.TcPOU');
  const cUri = vscode.Uri.file(cPath);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.window.showTextDocument(cUri);
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(vscode.window.activeTextEditor!.document.uri.scheme, 'file', 'conflicted file stays XML');
  await vscode.commands.executeCommand('iecode.autoResolveXml', cUri);
  const cView = await until(() => { const d = vscode.window.activeTextEditor?.document; return d?.uri.scheme === 'iecode' ? d : undefined; });
  assert.ok(cView, 'auto-resolve opens the ST view');
  assert.equal(cView.uri.fsPath, cUri.fsPath, 'ST view of the conflicted file');
  assert.equal(cView.getText().split(/\r?\n/).filter(l => l.startsWith('<<<<<<<')).length, 1, 'one code conflict left');
  const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', cView.uri);
  assert.deepEqual(lenses.map(l => l.command?.title), ['Accept Current Change', 'Accept Incoming Change', 'Accept Both Changes']);
  const start = lenses[0].command!.arguments![1] as number;
  await vscode.commands.executeCommand('iecode.mergeAccept', cView.uri, start, 'current');
  assert.ok(await cView.save(), 'resolved view saved');
  const resolved = await fs.readFile(cPath, 'utf8');
  assert.ok(!/^(<{7}|={7}|>{7})(?:\s|$)/m.test(resolved), 'no conflict marker left on disk');
  const { decode } = await import('../../src/model');
  assert.ok(decode(resolved).includes('TRUE AND FALSE'), 'decodes, kept the current side');

  // module class viewer: opens for .tmc, "Open as XML" stays available as XML text
  const tmcUri = vscode.Uri.file(join(ws, 'Machine.tmc'));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.open', tmcUri);
  const tmcTab = await until(() => { const t = vscode.window.tabGroups.activeTabGroup.activeTab?.input; return t instanceof vscode.TabInputCustom ? t : undefined; });
  assert.ok(tmcTab instanceof vscode.TabInputCustom && tmcTab.viewType === 'iecode.tmcViewer', 'viewer opens for .tmc');
  await vscode.commands.executeCommand('vscode.openWith', tmcUri, 'default');
  const tmcText = await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === tmcUri.fsPath ? vscode.window.activeTextEditor : undefined);
  assert.equal(tmcText?.document.languageId, 'xml', '.tmc as text is XML');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  // library manager and graph open without errors
  await vscode.commands.executeCommand('iecode.libraries');
  await vscode.commands.executeCommand('iecode.showGraph');
  await new Promise(r => setTimeout(r, 1000));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  // a function block that misses an interface member is underlined; the quick fix adds the stub
  const plcDir = join(ws, 'ws/apps/MachineX/MachineX/PLC1');
  const itfPath = join(plcDir, 'Interfaces/I_Motor.TcIO');
  const fbPath = join(plcDir, 'POUs/Motion/FB_Motor.TcPOU');
  await fs.writeFile(itfPath, (await fs.readFile(itfPath, 'utf8')).replace(/( {4}<\/Method>)(\r?\n)/, (_m, close: string, eol: string) =>
    [close, '    <Method Name="Stop" Id="{cccccccc-0000-0000-0000-000000000003}">', '      <Declaration><![CDATA[METHOD Stop : BOOL', ']]></Declaration>', '    </Method>', ''].join(eol)));
  await fs.writeFile(fbPath, (await fs.readFile(fbPath, 'utf8')).replace('FUNCTION_BLOCK FB_Motor', 'FUNCTION_BLOCK FB_Motor IMPLEMENTS I_Motor'));
  await vscode.commands.executeCommand('iecode.refresh');
  await vscode.commands.executeCommand('iecode.openAsST', vscode.Uri.file(fbPath));
  const fbDoc = (await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === fbPath ? vscode.window.activeTextEditor : undefined))!.document;
  const missing = await until(() => vscode.languages.getDiagnostics(fbDoc.uri).find(d => d.code === 'iecode.missingMembers'));
  assert.ok(missing, 'missing interface member is reported');
  assert.match(missing.message, /I_Motor\.Stop/);
  const fixes = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', fbDoc.uri, missing.range, vscode.CodeActionKind.QuickFix.value);
  const fix = fixes.find(a => a.title === 'Implement method Stop');
  assert.ok(fix?.edit, 'quick fix offered');
  await vscode.workspace.applyEdit(fix.edit);
  assert.match(fbDoc.getText(), /\/\/==== METHOD Stop ====\nMETHOD PUBLIC Stop : BOOL\n\/\/---- IMPLEMENTATION ----\n$/);
  await until(() => !vscode.languages.getDiagnostics(fbDoc.uri).some(d => d.code === 'iecode.missingMembers') || undefined);
  await fbDoc.save();
  assert.match(await fs.readFile(fbPath, 'utf8'), /<Method Name="Stop"/);

  // UML class diagram of the function block opens
  await vscode.commands.executeCommand('iecode.umlDiagram', vscode.Uri.file(fbPath));
  const umlTab = await until(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'UML: FB_Motor' || undefined);
  assert.ok(umlTab, 'UML panel open');

  // a .plcproj out of step with the disk is underlined; a quick fix and Resolve Project File repair it
  const plcprojPath = join(plcDir, 'PLC1.plcproj');
  const plcprojBefore = await fs.readFile(plcprojPath, 'utf8');
  const mainEntry = '    <Compile Include="POUs\\MAIN.TcPOU">\r\n      <SubType>Code</SubType>\r\n    </Compile>\r\n';
  assert.ok(plcprojBefore.includes(mainEntry));
  await fs.writeFile(plcprojPath, plcprojBefore.replace(mainEntry, mainEntry + mainEntry + mainEntry.replace('MAIN', 'FB_Gone')));
  await fs.writeFile(join(plcDir, 'POUs/FB_Extra.TcPOU'), (await fs.readFile(join(plcDir, 'POUs/MAIN.TcPOU'), 'utf8')).replace(/Name="MAIN"/, 'Name="FB_Extra"'));
  const plcprojDoc = await vscode.workspace.openTextDocument(plcprojPath);
  await vscode.window.showTextDocument(plcprojDoc);
  const codes = () => vscode.languages.getDiagnostics(plcprojDoc.uri).map(d => String(d.code)).sort().join(',');
  assert.equal(await until(() => codes() === 'duplicate,missing-file,unlisted' ? codes() : undefined), 'duplicate,missing-file,unlisted', `plcproj diagnostics: ${codes()}`);
  const dupDiag = vscode.languages.getDiagnostics(plcprojDoc.uri).find(d => d.code === 'duplicate')!;
  const dupFixes = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', plcprojDoc.uri, dupDiag.range, vscode.CodeActionKind.QuickFix.value);
  const dupFix = dupFixes.find(a => a.title === 'Remove the duplicate entry');
  assert.ok(dupFix?.edit, 'duplicate quick fix offered');
  await vscode.workspace.applyEdit(dupFix.edit);
  assert.ok(await plcprojDoc.save(), 'quick fix saved');
  assert.equal(await until(() => codes() === 'missing-file,unlisted' ? codes() : undefined), 'missing-file,unlisted', `after the quick fix: ${codes()}`);
  const resolveChanges = await vscode.commands.executeCommand<string[]>('iecode.resolveProjectFile', plcprojDoc.uri, { apply: true });
  assert.deepEqual(resolveChanges, ['Remove Compile POUs\\FB_Gone.TcPOU (not found)', 'Add Compile POUs\\FB_Extra.TcPOU']);
  const plcprojAfter = await fs.readFile(plcprojPath, 'utf8');
  const motorEnd = plcprojBefore.indexOf('</Compile>', plcprojBefore.indexOf('FB_Motor.TcPOU')) + '</Compile>'.length;
  assert.equal(plcprojAfter, plcprojBefore.slice(0, motorEnd)
    + '\r\n    <Compile Include="POUs\\FB_Extra.TcPOU">\r\n      <SubType>Code</SubType>\r\n    </Compile>' + plcprojBefore.slice(motorEnd),
    `resolved: only the stale entry removed and the new file added, BOM and CRLF kept:\n${JSON.stringify(plcprojAfter)}`);
  assert.ok(await until(() => vscode.languages.getDiagnostics(plcprojDoc.uri).length === 0 || undefined), 'no plcproj diagnostics left');

  // a search hit opens the XML file with a selection: the ST view selects the same code (positions differ from the XML)
  const motorXml = await fs.readFile(path, 'utf8');
  const hitText = '_fSpeed := fSetSpeed;';
  const lineStarts = motorXml.split('\n');
  const hitLine = lineStarts.findIndex(l => l.includes(hitText));
  const hitCol = lineStarts[hitLine].indexOf(hitText);
  await vscode.window.showTextDocument(vscode.Uri.file(path),
    { selection: new vscode.Range(hitLine, hitCol, hitLine, hitCol + hitText.length), preview: true });
  const hitEd = await until(() => {
    const e = vscode.window.activeTextEditor;
    return e?.document.uri.scheme === 'iecode' && e.document.getText(e.selection) === hitText ? e : undefined;
  });
  assert.ok(hitEd, `search hit selected in the ST view: ${JSON.stringify(vscode.window.activeTextEditor?.document.getText(vscode.window.activeTextEditor.selection))}`);

  console.log('E2E OK');
}
