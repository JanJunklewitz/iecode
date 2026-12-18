// Object lint: structure findings (raw XML, `file:` documents), code and OOP findings (decoded ST view, `iecode:` documents)
// in the Problems panel, quick fixes for the safe ones, and "Lint Objects" for the whole workspace.
// A quick fix is recomputed against the current document text and refused when the text changed since the finding.

import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CODE_RULES, checkCodeView } from '../core/codeRules';
import { CONFIG_NAME, ConfigError, IECodeConfig, configFor, defaultConfig } from '../core/iecodeConfig';
import { Finding, Level, applyLevels, summaryText, textVersion } from '../core/findings';
import { OOP_RULES, checkOop } from '../core/oopRules';
import { STRUCTURE_RULES, checkStructure } from '../core/structureRules';
import { buildUnitIndex } from '../core/unitIndex';
import { Unit, unitOfFile } from '../core/workspace';
import type { IndexedObject } from '../lang/index';
import { LibrarySources } from '../lang/librarySources';
import { decode } from '../model';
import { WorkspaceState } from '../state';

const SCHEME = 'iecode';
const SOURCE = 'IECode';
const OBJECT_FILE = /\.(TcPOU|TcDUT|TcGVL|TcIO)$/i;
const DEFAULTS: Record<string, Level | 'off'> = Object.fromEntries([...STRUCTURE_RULES, ...OOP_RULES, ...CODE_RULES].map(r => [r.id, r.level]));
const SEVERITY: Record<Level, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information, hint: vscode.DiagnosticSeverity.Hint,
};

const cfg = () => vscode.workspace.getConfiguration('iecode.lint');
const enabled = () => cfg().get<boolean>('enabled', true);
/** Rule levels: the VS Code setting wins over .iecode.json, which wins over the default of the rule. */
const overrides = (c: IECodeConfig) => ({ ...c.lint.rules, ...cfg().get<Record<string, Level | 'off'>>('rules', {}) });
const levels = (fs_: Finding[], c: IECodeConfig) => applyLevels(fs_, overrides(c), DEFAULTS);
const isObjectFile = (p: string) => OBJECT_FILE.test(p);
const key = (p: string) => p.toLowerCase();

export function registerLint(ctx: vscode.ExtensionContext, state: WorkspaceState, libraries: LibrarySources): void {
  const diags = vscode.languages.createDiagnosticCollection('iecode-lint');
  /** Hash of the text each published URI was analysed from, and the URIs each unit's OOP run published. */
  const versions = new Map<string, string>();
  const oopUris = new Map<string, Set<string>>();
  /** Counter per unit: only the latest OOP run publishes, so overlapping runs cannot leave untracked diagnostics. */
  const oopRun = new Map<string, number>();
  const timers = new Map<string, NodeJS.Timeout>();
  let queue: Promise<void> = Promise.resolve();
  /** Code findings share the `iecode:` URIs with the OOP findings, which replace all of theirs per run: a collection of their own. */
  const codeDiags = vscode.languages.createDiagnosticCollection('iecode-code');
  const configDiags = vscode.languages.createDiagnosticCollection('iecode-config');
  ctx.subscriptions.push(diags, codeDiags, configDiags, { dispose: () => timers.forEach(t => clearTimeout(t)) });

  const toDiagnostic = (f: Finding) => {
    const d = new vscode.Diagnostic(new vscode.Range(f.line, f.col, f.endLine, f.endCol), f.message, SEVERITY[f.level]);
    d.source = SOURCE;
    d.code = f.rule;
    return d;
  };
  const publish = (uri: vscode.Uri, found: Finding[]) => {
    versions.set(uri.toString(), found[0]?.version ?? '');
    diags.set(uri, found.map(toDiagnostic));
  };

  /** The .iecode.json that applies to a file; a broken one is reported in the Problems panel and ignored. */
  const configOf = (file: string): IECodeConfig => {
    const note = (f: string, messages: string[], severity: vscode.DiagnosticSeverity) => configDiags.set(vscode.Uri.file(f), messages.map(m => {
      const d = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), m.replace(`${f}: `, ''), severity);
      d.source = SOURCE;
      return d;
    }));
    try {
      const c = configFor(file);
      if (c.file) note(c.file, c.warnings, vscode.DiagnosticSeverity.Warning);
      return c;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      note(e.file, [e.message], vscode.DiagnosticSeverity.Error);
      return defaultConfig();
    }
  };

  /** Text of a file as VS Code sees it: an open (possibly edited) XML document, else the disk. */
  const readXml = async (file: string) => {
    const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && key(d.uri.fsPath) === key(file));
    return open ? open.getText() : fs.readFile(file, 'utf8').catch(() => undefined);
  };

  /** The code rules on the ST view: the open document (its positions count), else the decoded file. */
  const lintCode = (file: string, xml: string, config: IECodeConfig): Finding[] => {
    const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === SCHEME && key(d.uri.fsPath) === key(file));
    let view: string;
    try { view = open ? open.getText() : decode(xml); } catch { return []; }   // no ST view: the structure rules say why
    // formatting every section costs time: only when the rule is on
    const format = (overrides(config)['not-formatted'] ?? 'off') !== 'off' ? config.format : undefined;
    return levels(checkCodeView(view, file, format), config);
  };

  const lintFile = async (file: string): Promise<Finding[]> => {
    const uri = vscode.Uri.file(file);
    const view = uri.with({ scheme: SCHEME });
    if (!enabled()) { diags.delete(uri); codeDiags.delete(view); return []; }
    const raw = await readXml(file);
    if (raw === undefined) { diags.delete(uri); codeDiags.delete(view); versions.delete(uri.toString()); return []; }
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;   // VS Code reports open documents without the BOM
    if (!enabled()) return [];   // switched off while the file was read
    const config = configOf(file);
    const namingPrefixes = { ...config.lint.namingPrefixes, ...cfg().get<Record<string, string>>('namingPrefixes', {}) };
    const found = levels(checkStructure(text, file, { namingPrefixes }), config);
    found.length ? publish(uri, found) : (diags.delete(uri), versions.delete(uri.toString()));
    const code = lintCode(file, text, config);
    code.length ? codeDiags.set(view, code.map(toDiagnostic)) : codeDiags.delete(view);
    return [...found, ...code];
  };

  /** Parsed library views, shared by all unit indexes: a library is parsed once, not once per unit and run. */
  const parsed = new Map<string, IndexedObject>();
  const unitIndexInput = {
    parsed,
    readFile: (f: string) => fs.readFile(f, 'utf8').catch(() => undefined),
    libraryObjects: (unit: Unit) => libraries.librariesOf(unit).flatMap(l => l.objects.flatMap(o => {
      const v = libraries.view(o.key);
      return v ? [{ key: o.key, view: v.text, library: v.library }] : [];
    })),
    namespaces: (unit: Unit) => {
      const m = new Map<string, string>();
      for (const r of unit.plc.references) { m.set(r.placeholder, r.effective.name); m.set(r.effective.name, r.effective.name); }
      for (const l of libraries.librariesOf(unit)) m.set(l.id.name, l.id.name);
      return m;
    },
  };

  /** OOP rules for every object of the unit: an object that instantiates or depends on a changed one is found as well. */
  const lintUnitOop = async (unit: Unit): Promise<Finding[]> => {
    const run = (oopRun.get(unit.id) ?? 0) + 1;
    oopRun.set(unit.id, run);
    const clear = () => {
      for (const u of oopUris.get(unit.id) ?? []) { diags.delete(vscode.Uri.parse(u)); versions.delete(u); }
      oopUris.delete(unit.id);
    };
    if (!enabled()) { clear(); return []; }
    const { index } = await buildUnitIndex(unit, state.current, unitIndexInput, []);
    if (oopRun.get(unit.id) !== run || !enabled()) return [];   // a newer run started while the index was built (it publishes), or lint was switched off meanwhile
    clear();   // the old findings stay visible while the index is built, and when the build fails
    const all: Finding[] = [];
    const uris = new Set<string>();
    const configs = new Map<string, IECodeConfig>();   // per folder: the files of a unit share them
    const configIn = (file: string) => {
      const dir = path.dirname(file);
      if (!configs.has(dir)) configs.set(dir, configOf(file));
      return configs.get(dir)!;
    };
    for (const o of unit.plc.objects) {
      const obj = index.get(o.file);
      if (!obj) continue;
      const found = levels(checkOop(index, obj), configIn(o.file));
      if (!found.length) continue;
      const uri = vscode.Uri.file(o.file).with({ scheme: SCHEME });
      publish(uri, found);
      uris.add(uri.toString());
      all.push(...found);
    }
    oopUris.set(unit.id, uris);
    return all;
  };

  /** The OOP rules of a unit, debounced per unit: many files opened or saved together cost one index build. */
  const scheduleUnit = (unit: Unit, delay: number) => {
    const k = `unit:${unit.id}`;
    clearTimeout(timers.get(k));
    // one unit after the other: all units at once would parse every library view in parallel
    timers.set(k, setTimeout(() => {
      timers.delete(k);
      queue = queue.then(() => lintUnitOop(unit)).then(() => undefined, e => console.warn(`IECode: lint ${unit.id}: ${(e as Error).message}`));
    }, delay));
  };
  const schedule = (file: string, delay = 400) => {
    const k = `file:${file}`;
    clearTimeout(timers.get(k));
    timers.set(k, setTimeout(() => {
      timers.delete(k);
      const unit = unitOfFile(state.current, file);
      void lintFile(file).then(() => unit && scheduleUnit(unit, 400)).catch(e => console.warn(`IECode: lint ${file}: ${(e as Error).message}`));
    }, delay));
  };
  /** After a model reload: the OOP rules of every unit again (structure findings follow open and save). */
  const scheduleAll = () => {
    // a project that is gone keeps no findings, and a run still in flight for it must not publish them again
    const live = new Set(state.current.units.map(u => u.id));
    for (const id of [...oopUris.keys(), ...oopRun.keys()]) {
      if (live.has(id)) continue;
      oopRun.set(id, (oopRun.get(id) ?? 0) + 1);
      for (const u of oopUris.get(id) ?? []) { diags.delete(vscode.Uri.parse(u)); versions.delete(u); }
      oopUris.delete(id);
    }
    state.current.units.forEach(u => scheduleUnit(u, 1500));
  };
  /** The object file behind an open document: the XML itself, or the ST view of it. */
  const objectFileOf = (d: vscode.TextDocument) => {
    if (d.uri.scheme !== 'file' && d.uri.scheme !== SCHEME) return undefined;
    const p = d.uri.with({ scheme: 'file' }).fsPath;
    return isObjectFile(p) ? p : undefined;
  };
  const lintOpenDocuments = () => vscode.workspace.textDocuments.forEach(d => { const f = objectFileOf(d); if (f) schedule(f, 0); });

  ctx.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(d => { if (isObjectFile(d.uri.fsPath)) schedule(d.uri.fsPath); }),
    vscode.workspace.onDidOpenTextDocument(d => { const f = objectFileOf(d); if (f) schedule(f, 0); }),
    // an edit makes the findings of that document stale until the next save
    vscode.workspace.onDidChangeTextDocument(e => {
      if (!e.contentChanges.length || e.document.uri.scheme !== SCHEME) return;
      for (const c of [diags, codeDiags]) if (c.has(e.document.uri)) c.delete(e.document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('iecode.lint')) return;
      if (!enabled()) { diags.clear(); codeDiags.clear(); versions.clear(); oopUris.clear(); return; }
      scheduleAll();
      lintOpenDocuments();   // levels, prefixes and the switch also change the structure findings of open files
    }),
    state.onDidChange(scheduleAll),
    // libraries load after the first lint run: bases and interfaces from them are unknown until then
    libraries.onDidChange(scheduleAll),
  );
  lintOpenDocuments();

  const configs = vscode.workspace.createFileSystemWatcher(`**/${CONFIG_NAME}`);
  const configChanged = () => { configDiags.clear(); scheduleAll(); lintOpenDocuments(); };
  ctx.subscriptions.push(configs, configs.onDidChange(configChanged), configs.onDidCreate(configChanged), configs.onDidDelete(configChanged));

  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.lintObjects', async () => {
    if (!enabled()) { void vscode.window.showInformationMessage('IECode: object lint is off (iecode.lint.enabled).'); return; }
    const units = state.current.units;
    if (!units.length) { void vscode.window.showInformationMessage('IECode: no PLC project found.'); return; }
    const all = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Linting objects' }, async progress => {
      const out: Finding[] = [];
      for (const [i, u] of units.entries()) {
        progress.report({ message: u.id, increment: 100 / units.length });
        for (const o of u.plc.objects) if (isObjectFile(o.file) && !o.encrypted) out.push(...await lintFile(o.file));
        out.push(...await lintUnitOop(u));
        if (i % 4 === 3) await new Promise(r => setImmediate(r));
      }
      return out;
    });
    void vscode.window.showInformationMessage(`IECode: ${summaryText(all)}`);
  }));

  // quick fixes exist for structure findings only, on the raw XML document
  ctx.subscriptions.push(vscode.languages.registerCodeActionsProvider({ scheme: 'file', pattern: '**/*.{TcPOU,TcDUT,TcGVL,TcIO}' }, {
    provideCodeActions(doc, _range, context) {
      const ours = context.diagnostics.filter(d => d.source === SOURCE && typeof d.code === 'string');
      if (!ours.length) return [];
      const text = doc.getText();
      // refuse when the document changed since the findings were published
      if (versions.get(doc.uri.toString()) !== textVersion(text)) return [];
      const current = checkStructure(text, doc.uri.fsPath);
      const actions: vscode.CodeAction[] = [];
      for (const d of ours) {
        const f = current.find(x => x.rule === d.code && x.fix && x.line === d.range.start.line && x.col === d.range.start.character);
        if (!f?.fix) continue;
        const a = new vscode.CodeAction(f.fix.title, vscode.CodeActionKind.QuickFix);
        a.diagnostics = [d];
        a.edit = new vscode.WorkspaceEdit();
        a.edit.replace(doc.uri, new vscode.Range(doc.positionAt(f.fix.edit.start), doc.positionAt(f.fix.edit.end)), f.fix.edit.text);
        actions.push(a);
      }
      return actions;
    },
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));
}
