import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import { decode, encode, hasXmlConflict, outline, viewOffset, HEADER_RE, IMPL_RE, ViewError, ConflictError } from './model';
import { WorkspaceState } from './state';
import { ProjectTree, registerAutoReveal } from './views/tree';
import { FilterTyping, filterMessage, sameFilter } from './core/treeFilter';
import type { TreeFilter } from './core/treeFilter';
import { showGraph } from './views/graph';
import { registerUml } from './views/umlDiagram';
import { showLibraryManager } from './views/libraryManager';
import type { Node } from './views/tree';
import * as objects from './commands/objects';
import * as projectFiles from './commands/projectFiles';
import * as projectCheck from './commands/projectCheck';
import { registerLint } from './commands/lint';
import { registerFormat } from './commands/format';
import { registerIoLinkChecks } from './commands/ioLinkChecks';
import * as engineering from './commands/engineering';
import * as language from './lang/providers';
import * as commentColor from './lang/commentColor';
import * as mergeConflicts from './lang/mergeConflicts';
import * as compare from './commands/compare';
import * as conflicts from './commands/conflicts';
import * as setup from './commands/setup';
import { owningProject, registerIoYaml, showIoLinks } from './views/ioLinks';
import { registerConfigDiff } from './views/configDiff';
import { showAdsInterface } from './views/adsInterface';
import { registerIoLinkView } from './views/ioLinkTree';
import { registerIndependentFileCommands } from './views/independentFiles';
import { isEncrypted } from './core/projects';
import { registerVisuEditor } from './views/visuEditor';
import { registerAiChat } from './commands/aiChat';
import { showProjectSettings } from './views/projectSettings';
import { showConfigPanel } from './views/configPanel';
import { registerPlcArchiveEditor } from './views/plcArchiveEditor';
import { registerTmcViewer } from './views/tmcViewer';
import { registerLogViewer } from './views/logViewer';
import { registerAdsWatch } from './views/adsWatch';
import { showAdsScope } from './views/adsScope';
import { registerAdsLmTools } from './ads/lmTools';
import { adsWriteGate } from './ads/adsWrite';
import { AdsHost } from './ads/host';
import { AdsMcpServer } from './ads/mcpServer';
import { registerClaudeConnect } from './ads/claudeConnect';
import { CLAUDE_TOOL_TIMEOUT_MS, gatePolicyFor } from './core/mcpTools';
import { SUMMARY_RE } from './core/plcArchive';
import { LIB_SCHEME, registerLibrarySources } from './lang/librarySources';
import { registerAnalysis } from './commands/analysis';
import { registerUnused } from './commands/unused';
import { registerImpact } from './commands/impact';
import { registerGraphExport } from './commands/graphExport';
import { registerBlame } from './commands/blame';
import { registerObjectHistory } from './commands/objectHistory';
import { registerObjectStage } from './commands/objectStage';

const SCHEME = 'iecode';
const LANG = 'twincat-st';
const EXT_RE = /\.(TcPOU|TcDUT|TcGVL|TcIO)$/i;

const toView = (file: vscode.Uri) => file.with({ scheme: SCHEME });
const toFile = (view: vscode.Uri) => view.with({ scheme: 'file' });

/**
 * Selection (as offsets) and text of the editor that opened `uri`, e.g. a search hit. The tab opens before its editor
 * exists and the editor gets its selection after that, so wait briefly for both. undefined: no selection (opened at the top).
 */
function openedSelection(uri: vscode.Uri, ms = 150): Promise<{ text: string; from: number; to: number } | undefined> {
  const mine = (e: vscode.TextEditor) => e.document.uri.toString() === uri.toString();
  const result = (e?: vscode.TextEditor) => {
    const { start, end } = e?.selection ?? new vscode.Range(0, 0, 0, 0);
    if (!e || (start.line === 0 && start.character === 0 && end.isEqual(start))) return undefined;
    return { text: e.document.getText(), from: e.document.offsetAt(start), to: e.document.offsetAt(end) };
  };
  const now = result(vscode.window.visibleTextEditors.find(mine));
  if (now) return Promise.resolve(now);
  return new Promise(resolve => {
    const done = (r?: { text: string; from: number; to: number }) => { clearTimeout(timer); subs.forEach(d => d.dispose()); resolve(r); };
    const check = (e?: vscode.TextEditor) => { const r = e && mine(e) ? result(e) : undefined; if (r) done(r); };
    const subs = [
      vscode.window.onDidChangeTextEditorSelection(e => check(e.textEditor)),
      vscode.window.onDidChangeVisibleTextEditors(eds => check(eds.find(mine))),
    ];
    const timer = setTimeout(() => done(), ms);
  });
}

/** Virtual file system: iecode:/path/X.TcPOU shows the ST view of file:/path/X.TcPOU. */
class TcStFileSystem implements vscode.FileSystemProvider {
  private emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  constructor(ctx: vscode.ExtensionContext) {
    const w = vscode.workspace.createFileSystemWatcher('**/*.{TcPOU,TcDUT,TcGVL,TcIO}');
    const fire = (type: vscode.FileChangeType) => (u: vscode.Uri) => this.emitter.fire([{ type, uri: toView(u) }]);
    ctx.subscriptions.push(w, w.onDidChange(fire(vscode.FileChangeType.Changed)), w.onDidDelete(fire(vscode.FileChangeType.Deleted)));
  }

  watch(): vscode.Disposable { return new vscode.Disposable(() => {}); }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const s = await fs.stat(toFile(uri).fsPath).catch(() => { throw vscode.FileSystemError.FileNotFound(uri); });
    return { type: vscode.FileType.File, ctime: s.ctimeMs, mtime: s.mtimeMs, size: s.size };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const xml = await fs.readFile(toFile(uri).fsPath, 'utf8').catch(() => { throw vscode.FileSystemError.FileNotFound(uri); });
    if (isEncrypted(xml)) throw vscode.FileSystemError.NoPermissions('This object is encrypted (TwinCAT object protection). Open it in TwinCAT XAE with a user that has access.');
    try {
      return Buffer.from(decode(stripBom(xml)), 'utf8');
    } catch (e) {
      if (e instanceof ConflictError) throw new vscode.FileSystemError(e.message);
      throw new vscode.FileSystemError(`Cannot show as ST: ${(e as Error).message}`);
    }
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    const path = toFile(uri).fsPath;
    const raw = await fs.readFile(path, 'utf8');
    const bom = raw.startsWith('\ufeff') ? '\ufeff' : '';
    let out: string;
    try {
      out = encode(stripBom(raw), Buffer.from(content).toString('utf8'));
    } catch (e) {
      // surfaces as "Failed to save ...: <message>" and keeps the editor dirty
      throw new vscode.FileSystemError(e instanceof ViewError ? e.message : `Save failed: ${(e as Error).message}`);
    }
    if (bom + out !== raw) await fs.writeFile(path, bom + out, 'utf8');
  }

  readDirectory(): [string, vscode.FileType][] { return []; }
  createDirectory(): void { throw vscode.FileSystemError.NoPermissions('Not supported'); }
  delete(): void { throw vscode.FileSystemError.NoPermissions('Delete the object in TwinCAT or the file explorer'); }
  rename(): void { throw vscode.FileSystemError.NoPermissions('Rename the object in TwinCAT'); }
}

const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

/** True when the file's XML structure (not just ST code inside CDATA) has unresolved conflict markers. */
const xmlConflict = async (file: vscode.Uri) => hasXmlConflict(await fs.readFile(file.fsPath, 'utf8').catch(() => ''));

export function activate(ctx: vscode.ExtensionContext) {
  ctx.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(SCHEME, new TcStFileSystem(ctx), { isCaseSensitive: true }),
  );

  // Workspace model, project tree and object commands.
  const state = new WorkspaceState();
  const libraries = registerLibrarySources(ctx, state);
  const analysis = registerAnalysis(ctx, state, libraries);
  const tree = new ProjectTree(state, libraries);
  const treeView = vscode.window.createTreeView('iecode.projects', { treeDataProvider: tree, showCollapseAll: true });
  const showFilterMessage = () => {
    const f = tree.filter();
    const h = f && tree.hits();
    treeView.message = f && h ? filterMessage(f, h.objects, h.projects) : undefined;
  };
  const applyTreeFilter = (f: TreeFilter | undefined) => {
    if (sameFilter(tree.filter(), f)) return; // a new generation would re-expand what the user collapsed
    tree.setFilter(f);
    showFilterMessage();
    void vscode.commands.executeCommand('setContext', 'iecode.treeFiltered', !!f);
  };
  let activeBox: vscode.InputBox | undefined;
  /** Closes the open box without restoring the filter from before it was typed (Clear must win over its rollback). */
  let closeBox: (() => void) | undefined;
  const filterTree = () => {
    // a second box would hide the first, whose hide handler then restores the filter from before it was typed
    if (activeBox) { activeBox.show(); return; }
    const before = tree.filter();
    const box = vscode.window.createInputBox();
    activeBox = box;
    box.title = 'Filter the project tree';
    box.placeholder = 'Name words and kinds, e.g. motor @fb (kinds: @fb @prg @fun @itf @gvl …)';
    box.value = before?.text ?? '';
    const typing = new FilterTyping(
      { set: (fn, ms) => setTimeout(fn, ms), clear: h => clearTimeout(h as ReturnType<typeof setTimeout>) },
      applyTreeFilter, msg => { box.validationMessage = msg; });
    closeBox = () => { typing.abandon(); box.hide(); };
    box.onDidChangeValue(v => typing.change(v));
    box.onDidAccept(() => { typing.change(box.value); if (typing.accept()) box.hide(); });
    // The filter is live while typing, so closing the box keeps what is shown. VS Code gives no reason for a hide, and
    // another quick input (a command wizard) closes this box too: rolling back there made the filter vanish.
    box.onDidHide(() => {
      activeBox = undefined;
      closeBox = undefined;
      typing.abandon();
      box.dispose();
    });
    box.ignoreFocusOut = true; // clicking a hit in the tree must not close the box
    box.show();
  };
  tree.setUnused(registerUnused(ctx, analysis, state));
  ctx.subscriptions.push(analysis.onDidChange(() => tree.refresh()), analysis.onDidInvalidate(() => tree.refresh()),
    // the marks in the tree follow the setting at once, and a switched-on setting starts the analysis of expanded projects
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('iecode.analysis.markUnused')) tree.refresh(); }));
  ctx.subscriptions.push(
    state,
    treeView,
    treeView.onDidExpandElement(e => tree.noteExpanded(e.element, true)),
    treeView.onDidCollapseElement(e => tree.noteExpanded(e.element, false)),
    registerAutoReveal(treeView, tree, state),
    vscode.commands.registerCommand('iecode.filterTree', () => filterTree()),
    vscode.commands.registerCommand('iecode.clearTreeFilter', () => { closeBox?.(); applyTreeFilter(undefined); }),
    state.onDidChange(showFilterMessage),
    vscode.commands.registerCommand('iecode.refresh', () => state.reload()),
    vscode.commands.registerCommand('iecode.showGraph', () => showGraph(state)),
    vscode.commands.registerCommand('iecode.libraries', (n?: Node) =>
      showLibraryManager(ctx, state, n?.kind === 'reference' ? n.ref.effective.name : undefined)),
  );
  const lang = language.register(ctx, state, libraries);
  registerImpact(ctx, analysis, state, lang);
  registerGraphExport(ctx, analysis, state);
  objects.register(ctx, state, lang);
  projectFiles.register(ctx, state);
  projectCheck.register(ctx, state);
  registerLint(ctx, state, libraries);
  registerFormat(ctx, state);
  registerIoLinkChecks(ctx, state);
  engineering.register(ctx, state);
  registerUml(ctx, state, lang);
  commentColor.register(ctx);
  mergeConflicts.register(ctx);
  compare.register(ctx);
  conflicts.register(ctx);
  setup.register(ctx);
  registerIoYaml(ctx);
  registerConfigDiff(ctx);
  registerBlame(ctx);
  registerObjectHistory(ctx);
  registerObjectStage(ctx);
  registerIoLinkView(ctx, state);
  registerIndependentFileCommands(ctx, state);
  registerVisuEditor(ctx);
  registerAiChat(ctx);
  registerPlcArchiveEditor(ctx);
  registerTmcViewer(ctx);
  registerLogViewer(ctx);
  // one gate per window: every AI write (Copilot and MCP) queues here and is bound to the confirmed target. The deadlines end
  // before Claude Code gives up on a call (it waited at least 300 s in the spike); no room for a dialog refuses every AI write.
  const policy = gatePolicyFor(CLAUDE_TOOL_TIMEOUT_MS) ?? { dialogMs: 0, operationMs: 0, maxQueued: 0 };
  const writeGate = adsWriteGate(AdsHost.get(ctx), () => vscode.workspace.name ?? 'no workspace', policy);
  ctx.subscriptions.push({ dispose: () => writeGate.dispose() });
  // serves this window's ADS tools to Claude Code (`iecode mcp` bridge) while the user-level Connect marker exists
  const mcpServer = new AdsMcpServer(ctx, state, writeGate);
  ctx.subscriptions.push(mcpServer);
  mcpServer.init();
  registerClaudeConnect(ctx, mcpServer);
  registerAdsWatch(ctx, state, mcpServer);
  registerAdsLmTools(ctx, state, writeGate);
  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.adsScope', () => showAdsScope(ctx)));
  // tree node; a .tsproj / .xti Uri (explorer) or resource state (Source Control)
  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.ioLinks', async (n?: Node | vscode.Uri | vscode.SourceControlResourceState) => {
    const uri = n instanceof vscode.Uri ? n : n && 'resourceUri' in n ? n.resourceUri : undefined;
    if (uri) return showIoLinks(ctx, state, uri.scheme === 'file' ? await owningProject(uri.fsPath) : undefined);
    const node = n as Node | undefined;
    if (node?.kind === 'system') return showIoLinks(ctx, state, node.project.file);
    const sln = node && 'unit' in node ? node.unit.solution : undefined;
    const tsproj = sln?.projects.find(p => !p.plcOnly && p.plcs.some(x => node && 'unit' in node && x.file === node.unit.plc.file))?.file;
    showIoLinks(ctx, state, tsproj);
  }));
  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.openConfig', () => showConfigPanel(ctx)));
  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.adsInterface', (n?: Node) =>
    showAdsInterface(ctx, state, n && 'unit' in n ? n.unit.plc.file : undefined)));
  // tree node, a .plcproj (explorer / editor) or a pick of the workspace's PLC projects
  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.projectSettings', async (n?: Node | vscode.Uri) => {
    let file = n instanceof vscode.Uri ? n.fsPath : n && 'unit' in n ? n.unit.plc.file : undefined;
    const active = vscode.window.activeTextEditor?.document.uri;
    if (!file && active && /\.plcproj$/i.test(active.fsPath)) file = active.fsPath;
    if (!file) {
      const units = state.current.units;
      if (!units.length) return vscode.window.showInformationMessage('IECode: no PLC project (.plcproj) in this workspace.');
      const pick = units.length === 1 ? { file: units[0].plc.file } : await vscode.window.showQuickPick(
        units.map(u => ({ label: u.id, description: u.group, file: u.plc.file })), { placeHolder: 'PLC project' });
      file = pick?.file;
    }
    if (file) showProjectSettings(file);
  }));
  void state.reload();

  // Give every iecode: document the ST language (also restored tabs after reload).
  const setLang = (d: vscode.TextDocument) => {
    if (![SCHEME, LIB_SCHEME, compare.REV_SCHEME, compare.SRC_SCHEME].includes(d.uri.scheme)) return;
    // visualizations, text lists, image pools and the visualization manager compare as YAML
    const lang = SUMMARY_RE.test(d.uri.path) ? 'yaml' : LANG;
    if (d.languageId !== lang) vscode.languages.setTextDocumentLanguage(d, lang);
  };
  vscode.workspace.textDocuments.forEach(setLang);
  ctx.subscriptions.push(vscode.workspace.onDidOpenTextDocument(setLang));

  // One warning per file at a time: openView and the tab redirect both see the same file opening.
  const warning = new Set<string>();
  const warnXmlConflict = async (file: vscode.Uri) => {
    const key = file.toString();
    if (warning.has(key)) return;
    warning.add(key);
    const pick = await Promise.resolve(vscode.window.showWarningMessage(
      `${file.path.split('/').pop()}: unresolved merge conflict in the XML structure. Resolve it here, then reopen as ST.`,
      'Auto-resolve XML', 'Open Merge Editor')).finally(() => warning.delete(key));
    if (pick === 'Auto-resolve XML') await vscode.commands.executeCommand('iecode.autoResolveXml', file);
    if (pick === 'Open Merge Editor') await vscode.commands.executeCommand('iecode.openMergeEditor', file);
  };

  const openView = async (file?: vscode.Uri) => {
    file ??= vscode.window.activeTextEditor?.document.uri;
    if (!file) return;
    // visualizations, text lists, tasks …: no ST view, open the file itself (e.g. from the project tree)
    if (!EXT_RE.test(file.path)) { if (file.scheme === 'file') await vscode.commands.executeCommand('vscode.open', file); return; }
    if (file.scheme === SCHEME) file = toFile(file);
    // conflicted XML: open the file itself and explain why
    if (file.scheme === 'file' && await xmlConflict(file)) {
      void warnXmlConflict(file);
      await vscode.window.showTextDocument(file, { preview: false });
      return;
    }
    const doc = await vscode.workspace.openTextDocument(toView(file));
    await vscode.window.showTextDocument(doc, { preview: false });
  };

  // A conflict in the XML structure (e.g. after a merge while the ST view is open): switch that tab to the XML.
  const toXmlOnConflict = async (file: vscode.Uri) => {
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs)
      .filter(t => t.input instanceof vscode.TabInputText && t.input.uri.scheme === SCHEME && t.input.uri.fsPath === file.fsPath);
    if (!tabs.length || !await xmlConflict(file)) return;
    for (const t of tabs) {
      await vscode.window.showTextDocument(file, { viewColumn: t.group.viewColumn, preview: false });
      await vscode.window.tabGroups.close(t);
    }
    void warnXmlConflict(file);
  };
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{TcPOU,TcDUT,TcGVL,TcIO}');
  ctx.subscriptions.push(watcher, watcher.onDidChange(toXmlOnConflict), watcher.onDidCreate(toXmlOnConflict));

  // Files the user explicitly asked to see as XML are not redirected.
  const xmlExempt = new Set<string>();

  ctx.subscriptions.push(
    vscode.commands.registerCommand('iecode.openAsST', (u?: vscode.Uri) => openView(u)),
    // editor, tree, explorer or a Source Control resource state (conflict bar)
    vscode.commands.registerCommand('iecode.openAsXml', async (u?: vscode.Uri | vscode.SourceControlResourceState | Node) => {
      const file = conflicts.targetUri(u);
      if (!file) return;
      xmlExempt.add(file.toString());
      await vscode.window.showTextDocument(file, { preview: false });
    }),
  );

  // Auto-redirect: opening a .TcPOU from the explorer shows the ST view instead of the XML.
  ctx.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(async e => {
    if (!vscode.workspace.getConfiguration('iecode').get<boolean>('openAsST', true)) return;
    for (const tab of e.opened) {
      const input = tab.input;
      if (!(input instanceof vscode.TabInputText)) continue;
      const u = input.uri;
      if (u.scheme !== 'file' || !EXT_RE.test(u.path) || xmlExempt.has(u.toString())) continue;
      // a merge conflict in the XML structure can only be resolved in the XML: keep that tab
      if (await xmlConflict(u)) {
        void warnXmlConflict(u);
        continue;
      }
      // a search hit, Go to Line … selects in the XML: select the same code in the view
      const sel = await openedSelection(u);
      const doc = await vscode.workspace.openTextDocument(toView(u));
      const editor = await vscode.window.showTextDocument(doc, { viewColumn: tab.group.viewColumn, preview: tab.isPreview });
      const at = (o: number) => { try { return sel && viewOffset(sel.text, o); } catch { return undefined; } };
      const from = sel && at(sel.from), to = sel && at(sel.to);
      if (from !== undefined && !doc.isDirty) {
        const range = new vscode.Range(doc.positionAt(from), doc.positionAt(to ?? from));
        editor.selection = new vscode.Selection(range.start, range.end);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      }
      // a preview tab may already have been replaced by the ST view
      const still = tab.group.tabs.find(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === u.toString());
      if (still) await vscode.window.tabGroups.close(still);
    }
  }));

  // Outline / breadcrumbs: one symbol per section.
  const selector: vscode.DocumentSelector = { language: LANG };
  ctx.subscriptions.push(vscode.languages.registerDocumentSymbolProvider(selector, {
    provideDocumentSymbols(doc) {
      const heads = outline(doc.getText());
      const kinds: Record<string, vscode.SymbolKind> = {
        METHOD: vscode.SymbolKind.Method, PROPERTY: vscode.SymbolKind.Property, GET: vscode.SymbolKind.Function,
        SET: vscode.SymbolKind.Function, ACTION: vscode.SymbolKind.Event, TRANSITION: vscode.SymbolKind.Event,
      };
      const end = (i: number) => (i + 1 < heads.length ? heads[i + 1].line - 1 : doc.lineCount - 1);
      const mainName = doc.uri.path.split('/').pop()!.replace(EXT_RE, '');
      const mainEnd = heads.length ? heads[0].line - 1 : doc.lineCount - 1;
      const syms = [new vscode.DocumentSymbol(mainName, '', vscode.SymbolKind.Class,
        new vscode.Range(0, 0, mainEnd, 0), new vscode.Range(0, 0, 0, 0))];
      heads.forEach((h, i) => {
        const r = new vscode.Range(h.line, 0, end(i), doc.lineAt(end(i)).text.length);
        syms.push(new vscode.DocumentSymbol(h.kind === 'GET' || h.kind === 'SET' ? `${h.name}.${h.kind.toLowerCase()}` : h.name,
          h.kind.toLowerCase(), kinds[h.kind], r, doc.lineAt(h.line).range));
      });
      return syms;
    },
  }));

  // Fold each section (and each implementation block) on its header line.
  ctx.subscriptions.push(vscode.languages.registerFoldingRangeProvider(selector, {
    provideFoldingRanges(doc) {
      const ranges: vscode.FoldingRange[] = [];
      const heads: number[] = [];
      for (let i = 0; i < doc.lineCount; i++) if (HEADER_RE.test(doc.lineAt(i).text)) heads.push(i);
      heads.forEach((h, i) => ranges.push(new vscode.FoldingRange(h, (heads[i + 1] ?? doc.lineCount) - 1, vscode.FoldingRangeKind.Region)));
      for (let i = 0; i < doc.lineCount; i++) {
        if (!IMPL_RE.test(doc.lineAt(i).text)) continue;
        const next = heads.find(h => h > i) ?? doc.lineCount;
        if (next - 1 > i) ranges.push(new vscode.FoldingRange(i, next - 1));
      }
      return ranges;
    },
  }));
}

export function deactivate() {}
