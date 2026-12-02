// Independent project files of a TwinCAT system project as a whole:
//
// - planSaveAllIndependent moves every inline EtherCAT box and OPC UA object of the IO device files, each inline
//   PLC project of the .tsproj, each inline PLC instance and each inline NC axis into its own .xti, nested items
//   included (a coupler's file then holds the references to its terminals' files), the way TwinCAT stores them.
//   OPC UA objects get files only down to MAX_OPCUA_FILE_LEVEL; the nodes below stay inline. Unlike TwinCAT's bulk
//   command it also moves disabled boxes.
// - findUnreferencedFiles lists the .xti files under _Config that nothing references any more (renamed or
//   removed items, old copies), plus the .bak copies TwinCAT leaves next to them.
//
// Both only compute; the caller writes or deletes.

import * as path from 'path';
import { promises as fs } from 'fs';
import { parseXml, XNode, child } from '../xml';
import { FileReader, hasAncestor, isItemNode, linkFileSet, text, walk } from './iotree';
import { Extraction, extractBox, extractNcAxis, extractPlcInstance, extractPlcProject, NotMovableError, pruneUnused, unsupportedItem } from './iolinkmasters';

export interface FileText { file: string; text: string }

export interface SaveAllPlan {
  /** New .xti files, parents before their children. */
  created: FileText[];
  /** Existing files that change (a box or PLC project replaced by its reference). */
  changed: FileText[];
  /** Created files that replace an existing file nothing referenced. */
  replaced: string[];
  /** Inline items left alone, with the reason. */
  skipped: string[];
  warnings: string[];
  /** The text each created and changed file had when the plan was made (undefined: no such file); see writeSaveAllPlan. */
  expected: { file: string; text: string | undefined }[];
  /** The system project the plan is for. */
  tsproj: string;
  /** Every file the references of the system project reach, found or not; see findPlanConflicts. */
  referenced: string[];
}

const key = (f: string) => path.resolve(f).toLowerCase();

/**
 * Longest .xti path TwinCAT XAE handles: MAX_PATH (259 characters) less the '.bak' copy it saves next to the file.
 * An item with a longer path stays inline (TwinCAT refuses to save it independently too).
 */
export const MAX_XTI_PATH = 255;

/**
 * Deepest level of an OPC UA object that still gets its own .xti, counted from its device: the server (1) and the
 * objects right below it (2). The nodes below those stay inline in their parent's file, so no folder opens below
 * the server's folder: build machines copy the project into deep folders, where longer paths break the tools.
 */
export const MAX_OPCUA_FILE_LEVEL = 2;

/** Level of the item a file stores, counted from its device (0): `TIID^<device>^<server>` gives 1. */
const levelOf = (itemPath: string) => Math.max(0, itemPath.split('^').length - 2);

const tooLong = (file: string) => {
  const n = path.resolve(file).length;
  return n > MAX_XTI_PATH ? `its file path would have ${n} characters, TwinCAT handles at most ${MAX_XTI_PATH}; shorten the name` : undefined;
};

/** Runs an extraction; for an item that cannot move (see NotMovableError) the reason instead. */
function attempt(extract: () => Extraction): Extraction | string {
  try { return extract(); } catch (e) { if (e instanceof NotMovableError) return e.reason; throw e; }
}

function rootOf(src: string): XNode | undefined {
  return parseXml(src.replace(/^﻿/, '')).children.find(c => !c.name.startsWith('?'));
}

/**
 * Inline boxes and TcCOM objects of a file whose nearest such ancestor is the file's own item (or none): the next
 * level to move.
 */
function topInlineBoxes(root: XNode): XNode[] {
  const out: XNode[] = [];
  for (const n of walk(root)) {
    if (!isItemNode(n) || n.attrs.File !== undefined || n.parent === root || hasAncestor(n, 'Mappings')) continue;
    let nested = false;
    for (let a = n.parent; a && a !== root; a = a.parent) if (isItemNode(a) && a.parent !== root) { nested = true; break; }
    if (!nested) out.push(n);
  }
  return out;
}

/**
 * Plans moving every inline box and OPC UA object of the IO device files of `tsproj`, each PLC project inline in
 * the .tsproj and the inline instance of each PLC project into its own .xti. Throws if two items would get the same
 * file, or an item would overwrite a file that is still referenced.
 */
export async function planSaveAllIndependent(tsproj: string, read: FileReader): Promise<SaveAllPlan> {
  const warnings: string[] = [];
  // Referenced files reserve their path even when missing: an item saved there would take over the reference.
  const missing: string[] = [];
  const files = await linkFileSet(tsproj, read, warnings, missing);
  const referenced = new Set([...files.map(f => key(f.path)), ...missing.map(key)]);
  const texts = new Map<string, FileText>();
  const changedKeys = new Set<string>();
  const created: FileText[] = [], replaced: string[] = [], skipped: string[] = [];
  const projectDir = path.dirname(path.resolve(tsproj));
  const rel = (f: string) => path.relative(projectDir, f);
  // The text of every file the plan writes, as read for the plan.
  const before = new Map<string, { file: string; text: string | undefined }>();
  const original = async (file: string) => {
    const t = await read(file);
    before.set(key(file), { file, text: t });
    return t;
  };

  const tsprojKey = key(tsproj);
  // Level of the item each IO file stores (see MAX_OPCUA_FILE_LEVEL); its inline items are one level deeper.
  const levels = new Map<string, number>();
  for (const f of files) {
    if (f.category !== 'IO' || key(f.path) === tsprojKey) continue;
    texts.set(key(f.path), { file: f.path, text: (await original(f.path)) ?? f.doc.src });
    levels.set(key(f.path), levelOf(f.itemPath ?? ''));
  }
  // Devices still inline in the .tsproj stay there: moving a device needs the .tsproj rewritten.
  const project = files.find(f => key(f.path) === tsprojKey)?.doc;
  const sysProject = project?.root && child(project.root, 'Project');
  const io = sysProject && child(sysProject, 'Io');
  for (const d of io?.children ?? []) {
    if (d.name === 'Device' && d.attrs.File === undefined) skipped.push(`${text(project!, child(d, 'Name')) || d.attrs.RemoteName || 'Device'}: device stored in the .tsproj (save it as independent file in TwinCAT first)`);
  }

  const queue = [...texts.keys()];
  while (queue.length) {
    const k = queue.shift()!;
    const entry = texts.get(k)!;
    const root = rootOf(entry.text);
    if (!root || root.name !== 'TcSmItem') continue;
    const level = (levels.get(k) ?? 0) + 1;
    // OPC UA nodes below the allowed level stay inline without being listed: that is the layout, not a failure.
    const boxes = topInlineBoxes(root)
      .filter(b => b.name !== 'Module' || level <= MAX_OPCUA_FILE_LEVEL)
      .sort((a, b) => b.start - a.start);
    let src = entry.text;
    for (const box of boxes) {
      const doc = { src: src.replace(/^﻿/, ''), root };
      const name = text(doc, child(box, 'Name')) || `${box.name} ${box.attrs.Id ?? '?'}`;
      const unsupported = unsupportedItem(box);
      if (unsupported) { skipped.push(`${name} in ${rel(entry.file)}: ${unsupported}`); continue; }
      // Offsets of boxes before this one are unchanged: the boxes are handled from the end of the file.
      const x = attempt(() => extractBox(src, entry.file, box.start, false));
      if (typeof x === 'string') { skipped.push(`${name} in ${rel(entry.file)}: ${x}`); continue; }
      const long = tooLong(x.file);
      if (long) { skipped.push(`${name} in ${rel(entry.file)}: ${long}`); continue; }
      const xk = key(x.file);
      if (texts.has(xk)) throw new Error(`Two items would be saved as ${rel(x.file)}. Rename one of them first.`);
      if (referenced.has(xk)) throw new Error(`${rel(x.file)} is already referenced by another item. Rename the box first.`);
      if (await original(x.file) !== undefined) replaced.push(x.file);
      const c = { file: x.file, text: x.content };
      created.push(c);
      texts.set(xk, c);
      levels.set(xk, level);
      queue.push(xk);
      src = x.parent;
    }
    if (src !== entry.text) {
      // Once per file, after its boxes moved: pruning shifts the offsets of everything below <DataTypes>.
      entry.text = pruneUnused(src);
      if (!created.includes(entry)) changedKeys.add(k);
    }
  }

  // PLC projects still inline in the .tsproj move to _Config/PLC, their instance on to _Config/<project>.
  const plcs = sysProject && child(sysProject, 'Plc');
  const inlinePlcs = (plcs?.children ?? []).filter(p => p.name === 'Project' && p.attrs.File === undefined).sort((a, b) => b.start - a.start);
  if (inlinePlcs.length) {
    const tsprojText = (await original(tsproj))!;
    let src = tsprojText;
    for (const p of inlinePlcs) {
      const name = `PLC project ${p.attrs.Name ?? '?'}`;
      if (!p.attrs.Name) { skipped.push(`${name}: it has no name`); continue; }
      // Offsets of projects before this one are unchanged: the projects are handled from the end of the file.
      const x = attempt(() => extractPlcProject(src, tsproj, p.start, false));
      if (typeof x === 'string') { skipped.push(`${name}: ${x}`); continue; }
      const long = tooLong(x.file);
      if (long) { skipped.push(`${name}: ${long}`); continue; }
      const xk = key(x.file);
      if (texts.has(xk)) throw new Error(`Two items would be saved as ${rel(x.file)}. Rename one of them first.`);
      if (referenced.has(xk)) throw new Error(`${rel(x.file)} is already referenced by another item. Rename the PLC project first.`);
      // The instance moves on to _Config/<project>; one that cannot keeps the whole project in the .tsproj.
      const inst = child(p, 'Instance');
      let y: Extraction | undefined;
      if (inst && inst.attrs.File === undefined) {
        const r = attempt(() => extractPlcInstance(x.content, x.file));
        const why = typeof r === 'string' ? r : tooLong(r.file);
        if (why) { skipped.push(`${name}: its instance cannot move (${why})`); continue; }
        y = r as Extraction;
        const yk = key(y.file);
        if (texts.has(yk) || yk === xk) throw new Error(`Two items would be saved as ${rel(y.file)}. Rename one of them first.`);
        if (referenced.has(yk)) throw new Error(`${rel(y.file)} is already referenced by another item. Rename the PLC instance first.`);
      }
      if (await original(x.file) !== undefined) replaced.push(x.file);
      const c = { file: x.file, text: y ? y.parent : x.content };
      created.push(c);
      texts.set(xk, c);
      src = x.parent;
      if (!y) continue;
      if (await original(y.file) !== undefined) replaced.push(y.file);
      const ci = { file: y.file, text: y.content };
      created.push(ci);
      texts.set(key(y.file), ci);
    }
    if (src !== tsprojText) {
      texts.set(tsprojKey, { file: path.resolve(tsproj), text: pruneUnused(src) });
      changedKeys.add(tsprojKey);
    }
  }
  for (const f of files) {
    const root = f.category === 'PLC' ? f.doc.root : undefined;
    const plc = root?.name === 'TcSmItem' ? child(root, 'Project') : undefined;
    const inst = plc && child(plc, 'Instance');
    if (!inst || inst.attrs.File !== undefined) continue;
    const raw = (await original(f.path)) ?? f.doc.src;
    const x = attempt(() => extractPlcInstance(raw, f.path));
    if (typeof x === 'string') { skipped.push(`PLC instance in ${rel(f.path)}: ${x}`); continue; }
    const long = tooLong(x.file);
    if (long) { skipped.push(`PLC instance in ${rel(f.path)}: ${long}`); continue; }
    const xk = key(x.file);
    if (texts.has(xk)) throw new Error(`Two items would be saved as ${rel(x.file)}. Rename one of them first.`);
    if (referenced.has(xk)) throw new Error(`${rel(x.file)} is already referenced by another item. Rename the PLC instance first.`);
    if (await original(x.file) !== undefined) replaced.push(x.file);
    const c = { file: x.file, text: x.content };
    created.push(c);
    texts.set(xk, c);
    const k = key(f.path);
    texts.set(k, { file: f.path, text: x.parent });
    changedKeys.add(k);
  }
  // An NC task inline in the .tsproj has no known reference format: listed, not moved.
  const nc = sysProject && child(sysProject, 'NC');
  if (nc && nc.attrs.File === undefined) {
    const task = nc.children.map(c => text(project!, child(c, 'Name'))).find(n => n);
    skipped.push(`NC task ${task || 'NC'}: stored in the .tsproj (save it as independent file in TwinCAT first)`);
  }

  // NC axes: each inline axis of an NC file moves to Axes/ next to it.
  for (const f of files) {
    const root = f.category === 'NC' ? rootOf(f.doc.src) : undefined;
    const ncNode = root?.name === 'TcSmItem' ? child(root, 'NC') : undefined;
    if (!root || !ncNode) continue;
    const axes = ncNode.children.filter(a => a.name === 'Axis' && a.attrs.File === undefined).sort((a, b) => b.start - a.start);
    const raw = (await original(f.path)) ?? f.doc.src;
    let src = raw;
    for (const axis of axes) {
      const name = text({ src: src.replace(/^﻿/, ''), root }, child(axis, 'Name')) || `Axis ${axis.attrs.Id ?? '?'}`;
      if (axis.attrs.AxisType !== '1') { skipped.push(`${name} in ${rel(f.path)}: AxisType ${axis.attrs.AxisType ?? '?'} is not supported`); continue; }
      // Offsets of axes before this one are unchanged: the axes are handled from the end of the file.
      const x = attempt(() => extractNcAxis(src, f.path, axis.start, false));
      if (typeof x === 'string') { skipped.push(`${name} in ${rel(f.path)}: ${x}`); continue; }
      const long = tooLong(x.file);
      if (long) { skipped.push(`${name} in ${rel(f.path)}: ${long}`); continue; }
      const xk = key(x.file);
      if (texts.has(xk)) throw new Error(`Two items would be saved as ${rel(x.file)}. Rename one of them first.`);
      if (referenced.has(xk)) throw new Error(`${rel(x.file)} is already referenced by another item. Rename the axis first.`);
      if (await original(x.file) !== undefined) replaced.push(x.file);
      const c = { file: x.file, text: x.content };
      created.push(c);
      texts.set(xk, c);
      src = x.parent;
    }
    if (src !== raw) {
      // Once per file, after its axes moved: pruning shifts the offsets of everything below <DataTypes>.
      const k = key(f.path);
      texts.set(k, { file: f.path, text: pruneUnused(src) });
      changedKeys.add(k);
    }
  }
  const changed = [...changedKeys].map(k => texts.get(k)!);
  const expected = [...created, ...changed].map(c => before.get(key(c.file)) ?? { file: c.file, text: undefined });
  return { created, changed, replaced, skipped, warnings, expected, tsproj: path.resolve(tsproj), referenced: [...files.map(f => f.path), ...missing] };
}

/** A file's text, undefined if it does not exist. */
async function current(file: string): Promise<string | undefined> {
  try { return await fs.readFile(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; }
}

/** Throws if a file the plan writes no longer has the text the plan was made from. */
export async function checkPlanUnchanged(plan: SaveAllPlan): Promise<void> {
  for (const e of plan.expected) {
    if (await current(e.file) !== e.text) throw new Error(`${e.file} changed since the plan was made; run the command again.`);
  }
}

/** Writes several plans, after checking all of them: one that is out of date stops the batch before any write. */
export async function writeSaveAllPlans(plans: SaveAllPlan[]): Promise<void> {
  for (const p of plans) await checkPlanUnchanged(p);
  const saved: string[] = [];
  for (const p of plans) {
    try {
      await writeSaveAllPlan(p);
    } catch (e) {
      if (!saved.length) throw e;
      throw new Error(`${(e as Error).message} Already saved: ${saved.length} system project${saved.length === 1 ? '' : 's'} (${saved.join(', ')}).`);
    }
    saved.push(p.tsproj);
  }
}

/**
 * Writes a plan. Refuses if a file it writes no longer has the text the plan was made from. Every file goes to a
 * temporary file next to it first and then replaces its target, the new files before the changed ones: a failed
 * write leaves no file cut short and every item in its old place.
 */
export async function writeSaveAllPlan(plan: SaveAllPlan): Promise<void> {
  await checkPlanUnchanged(plan);
  const staged: { tmp: string; file: string }[] = [];
  const done: string[] = [];
  const madeDirs: string[] = [];
  try {
    for (const c of [...plan.created, ...plan.changed]) {
      const dir = path.dirname(c.file);
      const first = await fs.mkdir(dir, { recursive: true });
      // mkdir returns the topmost folder it created: that one and the ones below it on the way are new.
      if (first) for (let d = dir; ; d = path.dirname(d)) { madeDirs.push(d); if (key(d) === key(first) || path.dirname(d) === d) break; }
      const tmp = path.join(path.dirname(c.file), `.${path.basename(c.file)}.${process.pid}-${staged.length}.iecode-tmp`);
      staged.push({ tmp, file: c.file });
      await fs.writeFile(tmp, c.text, 'utf8');
    }
    for (const s of staged) {
      await fs.rename(s.tmp, s.file);
      done.push(s.file);
    }
  } catch (e) {
    for (const s of staged) await fs.rm(s.tmp, { force: true }).catch(() => undefined);
    // The folders this write created and left empty go again, the deepest first (rmdir keeps a folder with files).
    for (const d of madeDirs.sort((a, b) => b.length - a.length)) await fs.rmdir(d).catch(() => undefined);
    const partly = done.length ? ` Already written: ${done.join(', ')}.` : ` Nothing of ${plan.tsproj} was written.`;
    throw new Error(`${(e as Error).message}${partly}`);
  } finally {
    for (const s of staged) await fs.rm(s.tmp, { force: true }).catch(() => undefined);
  }
}

/**
 * The plans of a Save Everything batch that have something to save, and the conflicts between them. A plan with
 * nothing to save takes part in the conflicts too: the files its project references must stay as they are.
 */
export function selectSaveAllBatch(plans: SaveAllPlan[]): { todo: SaveAllPlan[]; conflicts: string[] } {
  const todo = plans.filter(p => p.created.length);
  return { todo, conflicts: findPlanConflicts(plans) };
}

/**
 * Conflicts between the plans of several system projects written together: a file more than one plan writes
 * (compared case-insensitively), and a file one plan creates that another project references.
 */
export function findPlanConflicts(plans: SaveAllPlan[]): string[] {
  const out = new Set<string>();
  const writers = new Map<string, SaveAllPlan>();
  for (const p of plans) for (const c of [...p.created, ...p.changed]) {
    const other = writers.get(key(c.file));
    if (other && other !== p) out.add(`${c.file}: written by both ${other.tsproj} and ${p.tsproj}`);
    else writers.set(key(c.file), p);
  }
  for (const p of plans) {
    const refs = new Set(p.referenced.map(key));
    for (const q of plans) {
      if (q === p) continue;
      for (const c of q.created) if (refs.has(key(c.file))) out.add(`${c.file}: created by ${q.tsproj}, but ${p.tsproj} references it`);
    }
  }
  return [...out];
}

async function* filesBelow(dir: string): AsyncGenerator<string> {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* filesBelow(p);
    else if (e.isFile()) yield p;
  }
}

/**
 * The .xti (and .xti.bak) files under the project's _Config folder that no item references. A file counts as
 * referenced if the reference chain from the .tsproj reaches it, or, to stay on the safe side, if any loaded file
 * names it in a File="…" attribute.
 */
export async function findUnreferencedFiles(tsproj: string, read: FileReader): Promise<string[]> {
  const warnings: string[] = [];
  const files = await linkFileSet(tsproj, read, warnings);
  const reached = new Set(files.map(f => key(f.path)));
  const named = new Set<string>();
  for (const f of files) for (const m of f.doc.src.matchAll(/\sFile="([^"]+)"/g)) named.add(path.basename(m[1].replace(/\\/g, '/')).toLowerCase());
  const out: string[] = [];
  for await (const f of filesBelow(path.join(path.dirname(path.resolve(tsproj)), '_Config'))) {
    const lower = f.toLowerCase();
    if (lower.endsWith('.xti.bak')) { out.push(f); continue; }
    if (!lower.endsWith('.xti') || reached.has(key(f)) || named.has(path.basename(lower))) continue;
    out.push(f);
  }
  return out.sort((a, b) => a.localeCompare(b));
}
