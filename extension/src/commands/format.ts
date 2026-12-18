// Format Document for the ST view (saving writes the result into the XML, so format on save works too) and
// "Format Objects…" for the files of a project, a folder or the whole workspace.

import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { output } from '../cli/iecode';
import { configFor } from '../core/iecodeConfig';
import { formatObject, formatView } from '../lang/format';
import { WorkspaceState } from '../state';
import type { Node } from '../views/tree';

const SCHEME = 'iecode';
const OBJECT_FILE = /\.(TcPOU|TcDUT|TcGVL|TcIO)$/i;

export function registerFormat(ctx: vscode.ExtensionContext, state: WorkspaceState): void {
  ctx.subscriptions.push(vscode.languages.registerDocumentFormattingEditProvider({ scheme: SCHEME, language: 'twincat-st' }, {
    provideDocumentFormattingEdits(doc) {
      const text = doc.getText().replace(/\r\n/g, '\n');
      let r;
      try { r = formatView(text, configFor(doc.uri.fsPath).format); } catch (e) {
        void vscode.window.showErrorMessage(`IECode: ${(e as Error).message}`);
        return [];
      }
      // no dialog: this also runs on every save, when a section is half written
      for (const x of r.errors) output.warn(`${doc.uri.fsPath} (ST view line ${x.line + 1}): not formatted, ${x.message}`);
      if (r.errors.length) vscode.window.setStatusBarMessage(`$(warning) IECode: ${r.errors.length} section(s) not formatted: line ${r.errors[0].line + 1}, ${r.errors[0].message}`, 8000);
      return r.text === text ? [] : [vscode.TextEdit.replace(new vscode.Range(0, 0, doc.lineCount, 0), r.text)];
    },
  }));

  ctx.subscriptions.push(vscode.commands.registerCommand('iecode.formatObjects', async (n?: Node) => {
    const unit = n && 'unit' in n ? n.unit : undefined;
    const units = unit ? [unit] : state.current.units;
    const dir = n?.kind === 'folder' ? n.rel.replace(/\/$/, '') + '/' : '';
    const files = [...new Set(units.flatMap(u => u.plc.objects)
      .filter(o => OBJECT_FILE.test(o.file) && !o.encrypted && o.rel.toLowerCase().startsWith(dir.toLowerCase())).map(o => o.file))];
    const what = dir ? `folder ${dir.slice(0, -1)}` : unit ? unit.id : 'the workspace';
    if (!files.length) { void vscode.window.showInformationMessage(`IECode: no objects to format in ${what}.`); return; }
    const ok = await vscode.window.showWarningMessage(`Format ${files.length} object file(s) of ${what}?`,
      { modal: true, detail: 'The files are changed on disk. Only whitespace and keyword case change. Commit first, so you can review the result or go back.' }, 'Format');
    if (ok !== 'Format') return;

    const dirty = new Set(vscode.workspace.textDocuments.filter(d => d.isDirty && OBJECT_FILE.test(d.uri.path)).map(d => d.uri.fsPath.toLowerCase()));
    let changed = 0, unsaved = 0, failed = 0;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Formatting objects', cancellable: true }, async (progress, token) => {
      for (const file of files) {
        if (token.isCancellationRequested) return;
        progress.report({ message: path.basename(file), increment: 100 / files.length });
        if (dirty.has(file.toLowerCase())) { unsaved++; output.warn(`${file}: not formatted, it has unsaved changes`); continue; }
        try {
          const bytes = await fs.readFile(file);
          const raw = bytes.toString('utf8');
          // writing back a file that is not UTF-8 would replace its umlauts by U+FFFD
          if (!Buffer.from(raw, 'utf8').equals(bytes)) throw new Error('the file is not UTF-8');
          const r = formatObject(raw, configFor(file).format);
          if (r.text !== raw) { await fs.writeFile(file, r.text, 'utf8'); changed++; }
          if (r.errors.length) failed++;
          for (const x of r.errors) output.warn(`${file} (ST view line ${x.line + 1}): section not formatted, ${x.message}`);
        } catch (e) { failed++; output.warn(`${file}: not formatted, ${(e as Error).message}`); }
      }
    });
    const notes = [unsaved ? `${unsaved} skipped (unsaved changes)` : '', failed ? `${failed} with errors` : ''].filter(Boolean).join(', ');
    const msg = `IECode: ${changed} of ${files.length} file(s) formatted${notes ? `, ${notes}` : ''}.`;
    if (!notes) { void vscode.window.showInformationMessage(msg); return; }
    if (await vscode.window.showWarningMessage(msg, 'Show Output')) output.show();
  }));
}
