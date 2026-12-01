// IO-Link structure of a TwinCAT system project: every IO-Link master box (EL6224, EP6224 …) with its ports, the
// device configured on each port (from the IODD data TwinCAT keeps in the box's <Xml><Port>) and the port's
// process data with the linked variables.
//
// A master's port is an 'IO-Link Channel' slot of the box: its module names the port, its PdoIndex points to the
// 'IO-Link PortN' PDO. The <Port> elements under <Xml> are the devices of the ports, in port order.
//
// Also moves an inline box into its own .xti ("independent project file"), the way TwinCAT stores it: the parent
// keeps <Box File="<name>.xti" Id=".."> with the PortABoxInfo, the new file holds the box with its images
// (renumbered from 1000) and the data types it uses. Links stay where they are, their owner names are absolute.

import * as path from 'path';
import { parseXml, XNode, child, escapeAttr } from '../xml';
import { Doc, FileReader, HwLink, LinkFile, hasAncestor, isAbsoluteOwner, isItemNode, linkFileSet, plcInstanceDir, shortName, snapshotOf, text, toFileName, walk } from './iotree';

export interface IoLinkDevice {
  vendor?: string;
  name?: string;
  family?: string;
  text?: string;
  /** IODD file name. */
  iodd?: string;
  vendorId?: number;
  deviceId?: number;
}

export interface IoLinkEntry { name: string; type: string; bitLen?: number; /** Linked values, short names (Plc^MAIN.x). */ linked: string[] }

export interface IoLinkPort {
  number: number;
  /** Name of the port's module, e.g. 'Valve terminal 1'; undefined for a port without module. */
  name?: string;
  /** Module type, e.g. 'IO-Link Slave', 'Digital Input'. */
  mode?: string;
  device?: IoLinkDevice;
  /** Name of the port's PDO, e.g. 'IO-Link Port1'. */
  pdo?: string;
  entries: IoLinkEntry[];
}

export interface IoLinkMaster {
  name: string;
  /** Full item path, TIID^device^…^box. */
  path: string;
  /** EtherCAT type, e.g. 'EP6224-3022 (IO Link Master Class B)'. */
  type?: string;
  /** File the box is stored in (absolute). */
  file: string;
  /** Offset of the <Box> in that file. */
  offset: number;
  /** The box is stored in a file of its own. */
  independent: boolean;
  ports: IoLinkPort[];
}

export interface IoLinkStructure { masters: IoLinkMaster[]; warnings: string[] }

const isChannelSlot = (s: XNode) => s.name === 'Slot' && /IO-?Link/i.test(s.attrs.Name ?? '');

function isMaster(box: XNode): boolean {
  const ec = child(box, 'EtherCAT');
  if (!ec) return false;
  if (/IO-?Link Master/i.test(ec.attrs.Type ?? '')) return true;
  return ec.children.some(isChannelSlot) || ec.children.some(p => p.name === 'Pdo' && /^IO-?Link Port\s*\d+/i.test(p.attrs.Name ?? ''));
}

/** TwinCAT writes numbers as '#x1600', '0x1600' or decimal. */
const num = (s: string | undefined) => {
  if (!s) return undefined;
  const t = s.trim();
  const v = /^(?:#x|0x)/i.test(t) ? parseInt(t.slice(2), 16) : parseInt(t, 10);
  return Number.isNaN(v) ? undefined : v;
};

function device(doc: Doc, port: XNode | undefined): IoLinkDevice | undefined {
  if (!port) return undefined;
  const t = (n: string) => text(doc, child(port, n)) || undefined;
  const d: IoLinkDevice = { vendor: t('VendorName'), name: t('DeviceName'), family: t('DeviceFamilyName'), text: t('DeviceText'), iodd: t('FileName') };
  // DirectParameter starts with the device id and the vendor id (4 bytes each, big endian).
  const direct = t('DirectParameter');
  if (direct && /^[0-9a-f]{16}/i.test(direct)) {
    d.deviceId = parseInt(direct.slice(0, 8), 16);
    d.vendorId = parseInt(direct.slice(8, 16), 16);
  }
  return d.name || d.vendor ? d : undefined;
}

/** Path of a box (not stored in its own file) from the item path of its file. */
function boxPath(f: LinkFile, box: XNode): string | undefined {
  const names: string[] = [];
  for (let a: XNode | undefined = box; a && a.parent && a.parent.name !== 'TcSmItem'; a = a.parent) {
    if (a.name !== 'Box') continue;
    const n = text(f.doc, child(a, 'Name'));
    if (!n) return undefined;
    names.unshift(n);
  }
  return names.length ? `${f.itemPath}^${names.join('^')}` : f.itemPath;
}

function masterOf(f: LinkFile, box: XNode, linked: Map<string, string[]>): IoLinkMaster | undefined {
  const doc = f.doc;
  const independent = box.parent?.name === 'TcSmItem';
  const full = independent ? f.itemPath : boxPath(f, box);
  if (!full) return undefined;
  const ec = child(box, 'EtherCAT')!;
  const pdos = new Map<number, XNode>();
  for (const p of ec.children) if (p.name === 'Pdo') { const i = num(p.attrs.Index); if (i !== undefined) pdos.set(i, p); }
  const devices = (child(box, 'Xml')?.children ?? []).filter(c => c.name === 'Port');

  const ports: IoLinkPort[] = ec.children.filter(isChannelSlot).map((slot, i) => {
    const module = child(slot, 'Module');
    const name = module ? text(doc, child(module, 'Name')) || undefined : undefined;
    const pdo = module?.children.filter(c => c.name === 'PdoIndex').map(c => pdos.get(num(text(doc, c)) ?? -1)).find(p => p);
    const pdoName = pdo?.attrs.Name;
    const number = num(/Port\s*(\d+)/i.exec(pdoName ?? '')?.[1]) ?? i + 1;
    const entries: IoLinkEntry[] = [];
    for (const e of pdo?.children ?? []) {
      if (e.name !== 'Entry' || !e.attrs.Name) continue;
      const io = [full, name, pdoName, e.attrs.Name].filter(Boolean).join('^');
      entries.push({ name: e.attrs.Name, type: text(doc, child(e, 'Type')), bitLen: num(e.attrs.BitLen), linked: linked.get(io) ?? [] });
    }
    return { number, name, mode: module?.attrs.Type, device: module ? device(doc, devices[i]) : undefined, pdo: pdoName, entries };
  });
  return { name: full.slice(full.lastIndexOf('^') + 1), path: full, type: ec.attrs.Type, file: f.path, offset: box.start, independent, ports };
}

/** Linked values by IO side (full path). */
function linkIndex(links: HwLink[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  const add = (io: string, other: string) => m.set(io, [...(m.get(io) ?? []), shortName(other)]);
  for (const l of links) {
    if (l.left.startsWith('TIID^')) add(l.left, l.right);
    if (l.right.startsWith('TIID^')) add(l.right, l.left);
  }
  return m;
}

/** Every IO-Link master of a system project, in the order of the IO tree. */
export async function readIoLinkStructure(tsproj: string, read: FileReader): Promise<IoLinkStructure> {
  const warnings: string[] = [];
  const files = await linkFileSet(tsproj, read, warnings);
  const linked = linkIndex(snapshotOf(tsproj, files, warnings).links);
  const masters: IoLinkMaster[] = [];
  for (const f of files) {
    if (f.category !== 'IO' || !f.doc.root) continue;
    for (const box of walk(f.doc.root)) {
      if (box.name !== 'Box' || box.attrs.File !== undefined || hasAncestor(box, 'Mappings') || !isMaster(box)) continue;
      const m = masterOf(f, box, linked);
      if (m) masters.push(m);
    }
  }
  return { masters, warnings };
}

// ---------------------------------------------------------------------------------------------
// Independent project file

/** An item that cannot move into its own file; a plan lists it with `reason` and leaves it inline. */
export class NotMovableError extends Error {
  constructor(message: string, readonly reason: string) { super(message); }
}

export interface Extraction {
  /** The parent file with the box replaced by a reference. */
  parent: string;
  /** Absolute path of the new .xti. */
  file: string;
  content: string;
}

/** Class name TwinCAT writes on the root of an independent box file, by BoxType. */
const BOX_CLASS: Record<string, string> = {
  '9099': 'CFlbTermDef', // EtherCAT terminal or box
  '9101': 'CEL60xxDef', // EL600x serial terminal
  '9093': 'CFlbDeviceTermDef', // EtherCAT terminal that is a fieldbus master itself (EL6731 …)
  '9051': 'CNvPubSubDef', // EtherCAT Automation Protocol publisher
  '9052': 'CNvPubSubDef', // EtherCAT Automation Protocol subscriber
};

/** True if `extractBox` can move a box of this BoxType into its own file. */
export const canExtractBoxType = (boxType: string | undefined) => boxType !== undefined && boxType in BOX_CLASS;

/** TcSmClass of the TcCOM objects of an IO device TwinCAT stores as <Module File="…">: the OPC UA client objects. */
const MODULE_CLASSES = new Set(['CTComOpcUaObjDef']);

/** Why `extractBox` cannot move this inline box or TcCOM object, or undefined if it can. */
export function unsupportedItem(n: XNode): string | undefined {
  if (n.name === 'Box') return canExtractBoxType(n.attrs.BoxType) ? undefined : `BoxType ${n.attrs.BoxType ?? '?'} is not supported`;
  if (n.name === 'Module') return MODULE_CLASSES.has(n.attrs.TcSmClass ?? '') ? undefined : `TcSmClass ${n.attrs.TcSmClass ?? '?'} is not supported`;
  return `${n.name} is not supported`;
}

/**
 * Moves the inline box or OPC UA object at `offset` of `parentFile` (an .xti) into its own .xti next to it, as
 * TwinCAT does. With `prune` (the default) the parent drops the data types and images it no longer uses; turn it
 * off to move several items of one file by their offsets, then call `pruneUnused` once.
 */
export function extractBox(parentSrc: string, parentFile: string, offset: number, prune = true): Extraction {
  const bom = parentSrc.startsWith('﻿') ? '﻿' : '';
  const src = bom ? parentSrc.slice(1) : parentSrc;
  const root = itemRoot(src, parentFile);
  const box = [...walk(root)].find(n => (n.name === 'Box' || n.name === 'Module') && n.start === offset);
  if (!box) throw new Error(`No box at offset ${offset} of ${path.basename(parentFile)}; reload and try again.`);
  if (box.attrs.File !== undefined || box.parent === root) throw new Error('The box is already stored in its own file.');
  const unsupported = unsupportedItem(box);
  if (unsupported) throw new Error(`Only EtherCAT terminals and boxes and OPC UA objects can be saved as an independent file here (${unsupported}).`);
  const isModule = box.name === 'Module';
  const doc: Doc = { src, root };
  const nameNode = child(box, 'Name');
  const name = text(doc, nameNode);
  if (!nameNode || !name || name === '__FILENAME__') throw new NotMovableError('The box has no name.', 'it has no name');

  // Folder: one per file and per inline box or object on the way (see iotree addFile); the file's own item (a
  // child of the root, named __FILENAME__) is the file itself, not a folder.
  const inline: string[] = [];
  for (let a = box.parent; a && a !== root; a = a.parent) if (isItemNode(a) && a.parent !== root) inline.unshift(text(doc, child(a, 'Name')));
  const dir = path.join(path.dirname(parentFile), path.basename(parentFile, path.extname(parentFile)), ...inline.map(toFileName));
  const fileName = toFileName(name) + '.xti';
  const eol = src.includes('\r\n') ? '\r\n' : '\n';

  // The box text, moved to depth 1, named __FILENAME__, without the PortABoxInfo that stays in the parent.
  const indent = indentOf(src, box);
  const ec = child(box, 'EtherCAT');
  const portInfo = ec?.attrs.PortABoxInfo;
  const cuts = fileNameCut(name, nameNode);
  if (ec && portInfo !== undefined) {
    const tag = src.slice(ec.start, ec.innerStart === ec.end ? ec.end : ec.innerStart);
    const m = /\s+PortABoxInfo="[^"]*"/.exec(tag)!;
    cuts.push({ start: ec.start + m.index, end: ec.start + m.index + m[0].length, text: '' });
  }
  const rootTag = src.slice(root.start, root.innerStart).replace(/\sClassName="[^"]*"/, ` ClassName="${isModule ? box.attrs.TcSmClass : BOX_CLASS[box.attrs.BoxType!]}"`);
  const content = itemFile(src, root, isModule ? rootTag.replace(/\sSubType="[^"]*"/, '') : rootTag.replace(/\sSubType="[^"]*"/, ` SubType="${box.attrs.BoxType}"`),
    movedBody(src, box, cuts, indent), [], eol, bom);

  const stub = isModule
    ? `<Module File="${escapeAttr(fileName)}"/>`
    : portInfo !== undefined
      ? `<Box File="${escapeAttr(fileName)}" Id="${escapeAttr(box.attrs.Id ?? '')}">${eol}${indent}\t<EtherCAT PortABoxInfo="${escapeAttr(portInfo)}"/>${eol}${indent}</Box>`
      : `<Box File="${escapeAttr(fileName)}" Id="${escapeAttr(box.attrs.Id ?? '')}"/>`;
  const parent = src.slice(0, box.start) + stub + src.slice(box.end);
  return { parent: bom + (prune ? pruneUnused(parent) : parent), file: path.join(dir, fileName), content };
}

/**
 * Moves the inline instance of the PLC project file `parentFile` (_Config/PLC/Plc.xti) into its own .xti in
 * _Config/<project name> (Plc Instance.xti), as TwinCAT does. The instance takes its data types and the links it owns along; their
 * owner names become relative to the instance file.
 */
export function extractPlcInstance(parentSrc: string, parentFile: string, prune = true): Extraction {
  const bom = parentSrc.startsWith('﻿') ? '﻿' : '';
  const src = bom ? parentSrc.slice(1) : parentSrc;
  const root = itemRoot(src, parentFile);
  const project = child(root, 'Project');
  const inst = project && child(project, 'Instance');
  if (!inst || inst.attrs.File !== undefined) throw new Error(`${path.basename(parentFile)} has no inline PLC instance.`);
  const doc: Doc = { src, root };
  const nameNode = child(inst, 'Name');
  const name = text(doc, nameNode);
  if (!nameNode || !name || name === '__FILENAME__') throw new NotMovableError('The PLC instance has no name.', 'it has no name');
  const fileName = toFileName(name) + '.xti';
  const eol = src.includes('\r\n') ? '\r\n' : '\n';

  // Links: the owners named after the instance ('Plc Instance', 'Plc Instance^…') move with it.
  const mappings = child(root, 'Mappings');
  const owners = (mappings?.children ?? []).filter(o => o.name === 'OwnerA' && (o.attrs.Name === name || o.attrs.Name?.startsWith(name + '^')));
  onlyAbsoluteOwnersB(owners);
  const ownerLines = owners.map(o => {
    const rest = o.attrs.Name!.slice(name.length + 1);
    const tag = src.slice(o.start, o.innerStart === o.end ? o.end : o.innerStart);
    return '\t\t' + tag.replace(/\sName="[^"]*"/, () => (rest ? ` Name="${escapeAttr(rest)}"` : '')) + src.slice(o.start + tag.length, o.end);
  });
  const tail = ownerLines.length ? ['\t<Mappings>', ...ownerLines, '\t</Mappings>'] : [];
  const rootTag = src.slice(root.start, root.innerStart).replace(/\sClassName="[^"]*"/, ' ClassName="CTComPlcObjDef"').replace(/\sSubType="[^"]*"/, '');
  const content = itemFile(src, root, rootTag, movedBody(src, inst, fileNameCut(name, nameNode), indentOf(src, inst)), tail, eol, bom);

  // The parent: the links leave first (they follow the instance), then the instance becomes its reference.
  if (mappings && mappings.start < inst.start && owners.length) throw new Error(`${path.basename(parentFile)}: links before the PLC project are not supported.`);
  let parent = cutLines(src, mappings && owners.length && owners.length === mappings.children.length ? [mappings] : owners);
  parent =parent.slice(0, inst.start) + `<Instance File="${escapeAttr(fileName)}"/>` + parent.slice(inst.end);
  return { parent: bom + (prune ? pruneUnused(parent) : parent), file: path.join(plcInstanceDir(parentFile, project.attrs.Name ?? path.basename(parentFile, path.extname(parentFile))), fileName), content };
}

/**
 * Moves the inline PLC project at `offset` of the .tsproj `tsprojFile` into _Config/PLC/<project>.xti, as TwinCAT
 * does. The project takes its data types and the links of the .tsproj it owns (TIPC^<project>^…) along, their owner
 * names relative to the project file; its instance stays inline (see extractPlcInstance). `prune` as for extractBox.
 */
export function extractPlcProject(tsprojSrc: string, tsprojFile: string, offset: number, prune = true): Extraction {
  const bom = tsprojSrc.startsWith('﻿') ? '﻿' : '';
  const src = bom ? tsprojSrc.slice(1) : tsprojSrc;
  const root = parseXml(src).children.find(c => !c.name.startsWith('?'));
  if (!root || root.name !== 'TcSmProject') throw new Error(`${path.basename(tsprojFile)} is not a TwinCAT project file (.tsproj).`);
  const project = [...walk(root)].find(n => n.name === 'Project' && n.parent?.name === 'Plc' && n.start === offset);
  if (!project) throw new Error(`No PLC project at offset ${offset} of ${path.basename(tsprojFile)}; reload and try again.`);
  const name = project.attrs.Name;
  if (project.attrs.File !== undefined || !name) throw new Error('The PLC project is already stored in its own file.');
  const fileName = toFileName(name) + '.xti';
  const eol = src.includes('\r\n') ? '\r\n' : '\n';

  // Links: the owners of the project's items (TIPC^Plc^Plc Instance) move with it, relative to the project file.
  const prefix = `TIPC^${name}^`;
  const mappings = child(root, 'Mappings');
  const owners = (mappings?.children ?? []).filter(o => o.name === 'OwnerA' && o.attrs.Name?.startsWith(prefix));
  onlyAbsoluteOwnersB(owners);
  const ownerLines = owners.map(o => {
    const tag = src.slice(o.start, o.innerStart === o.end ? o.end : o.innerStart);
    return '\t\t' + tag.replace(/\sName="[^"]*"/, () => ` Name="${escapeAttr(o.attrs.Name!.slice(prefix.length))}"`) + src.slice(o.start + tag.length, o.end);
  });
  const tail = ownerLines.length ? ['\t<Mappings>', ...ownerLines, '\t</Mappings>'] : [];
  // TwinCAT keeps the root attributes of the .tsproj but TcVersionFixed.
  const rootTag = src.slice(root.start, root.innerStart).replace(/^<TcSmProject/, '<TcSmItem').replace(/\s+(?:TcVersionFixed|ClassName)="[^"]*"/g, '').replace(/\s*>$/, ' ClassName="CNestedPlcProjDef">');
  const content = itemFile(src, root, rootTag, movedBody(src, project, [], indentOf(src, project)), tail, eol, bom);

  // The .tsproj: the links leave first (they follow the project), then the project becomes its reference.
  if (mappings && mappings.start < project.start && owners.length) throw new Error(`${path.basename(tsprojFile)}: links before the PLC project are not supported.`);
  let parent = cutLines(src, mappings && owners.length && owners.length === mappings.children.length ? [mappings] : owners);
  parent = parent.slice(0, project.start) + `<Project File="${escapeAttr(fileName)}"/>` + parent.slice(project.end);
  return { parent: bom + (prune ? pruneUnused(parent) : parent), file: path.join(path.dirname(tsprojFile), '_Config', 'PLC', fileName), content };
}

/**
 * Moves the inline axis at `offset` of the NC file `ncFile` (_Config/NC/NC.xti) into _Config/NC/Axes/<axis>.xti, as
 * TwinCAT does. The axis takes its data types and the links the NC file owns for it (Axes^<axis>^…) along, their
 * owner names relative to the axis file. `prune` as for extractBox.
 */
export function extractNcAxis(ncSrc: string, ncFile: string, offset: number, prune = true): Extraction {
  const bom = ncSrc.startsWith('﻿') ? '﻿' : '';
  const src = bom ? ncSrc.slice(1) : ncSrc;
  const root = itemRoot(src, ncFile);
  const axis = [...walk(root)].find(n => n.name === 'Axis' && n.parent?.name === 'NC' && n.start === offset);
  if (!axis) throw new Error(`No axis at offset ${offset} of ${path.basename(ncFile)}; reload and try again.`);
  if (axis.attrs.File !== undefined) throw new Error('The axis is already stored in its own file.');
  if (axis.attrs.AxisType !== '1') throw new Error(`Only axes of AxisType 1 can be saved as an independent file here (AxisType ${axis.attrs.AxisType ?? '?'} is not supported).`);
  const doc: Doc = { src, root };
  const nameNode = child(axis, 'Name');
  const name = text(doc, nameNode);
  if (!nameNode || !name || name === '__FILENAME__') throw new NotMovableError('The axis has no name.', 'it has no name');
  const fileName = toFileName(name) + '.xti';
  const eol = src.includes('\r\n') ? '\r\n' : '\n';

  // Links: the owners named after the axis ('Axes^Axis 1', 'Axes^Axis 1^…') move with it.
  const prefix = `Axes^${name}`;
  const mappings = child(root, 'Mappings');
  const owners = (mappings?.children ?? []).filter(o => o.name === 'OwnerA' && (o.attrs.Name === prefix || o.attrs.Name?.startsWith(prefix + '^')));
  onlyAbsoluteOwnersB(owners);
  const ownerLines = owners.map(o => {
    const rest = o.attrs.Name!.slice(prefix.length + 1);
    const tag = src.slice(o.start, o.innerStart === o.end ? o.end : o.innerStart);
    return '\t\t' + tag.replace(/\sName="[^"]*"/, () => (rest ? ` Name="${escapeAttr(rest)}"` : '')) + src.slice(o.start + tag.length, o.end);
  });
  const tail = ownerLines.length ? ['\t<Mappings>', ...ownerLines, '\t</Mappings>'] : [];
  const rootTag = src.slice(root.start, root.innerStart).replace(/\sSubType="[^"]*"/, '').replace(/\sClassName="[^"]*"/, ' ClassName="CNcAxisDef" SubType="1"');
  const content = itemFile(src, root, rootTag, movedBody(src, axis, fileNameCut(name, nameNode), indentOf(src, axis)), tail, eol, bom);

  // The NC file: the links leave first (they follow the axis), then the axis becomes its reference.
  if (mappings && mappings.start < axis.start && owners.length) throw new Error(`${path.basename(ncFile)}: links before the axes are not supported.`);
  let parent = cutLines(src, mappings && owners.length && owners.length === mappings.children.length ? [mappings] : owners);
  parent = parent.slice(0, axis.start) + `<Axis File="${escapeAttr(fileName)}" Id="${escapeAttr(axis.attrs.Id ?? '')}"/>` + parent.slice(axis.end);
  return { parent: bom + (prune ? pruneUnused(parent) : parent), file: path.join(path.dirname(ncFile), 'Axes', fileName), content };
}

/**
 * The owners that move with an item get names relative to its file. An <OwnerB> relative to the old file would then
 * be read relative to the new one and name another item, so such links keep the item where it is.
 */
function onlyAbsoluteOwnersB(owners: XNode[]): void {
  for (const o of owners) for (const b of o.children) {
    if (b.name !== 'OwnerB' || isAbsoluteOwner(b.attrs.Name ?? '')) continue;
    const name = b.attrs.Name ?? '';
    throw new NotMovableError(`The item links to a relative owner (${name}); moving it is not supported.`, `links to a relative owner (${name}), not supported`);
  }
}

function itemRoot(src: string, file: string): XNode {
  const root = parseXml(src).children.find(c => !c.name.startsWith('?'));
  if (!root || root.name !== 'TcSmItem') throw new Error(`${path.basename(file)} is not a TwinCAT item file (.xti).`);
  return root;
}

const indentOf = (src: string, n: XNode) => /^[\t ]*/.exec(src.slice(src.lastIndexOf('\n', n.start - 1) + 1, n.start))![0];

type Cut = { start: number; end: number; text: string };

/** The name becomes __FILENAME__; a name the file name cannot spell (a '/' becomes %_2F) stays, as TwinCAT does. */
const fileNameCut = (name: string, nameNode: XNode): Cut[] =>
  toFileName(name) === name ? [{ start: nameNode.innerStart, end: nameNode.innerEnd, text: '__FILENAME__' }] : [];

/**
 * The text of `n` with the cuts applied, moved from its indent to depth 1. Only lines that start with a tag move:
 * the lines of a multi-line text (a CDATA comment) stay as they are, as TwinCAT keeps them.
 */
function movedBody(src: string, n: XNode, cuts: Cut[], indent: string): string {
  let body = src.slice(n.start, n.end);
  for (const c of [...cuts].sort((a, b) => b.start - a.start)) body = body.slice(0, c.start - n.start) + c.text + body.slice(c.end - n.start);
  const strip = indent.length > 1 ? indent.slice(1) : '';
  if (!strip) return body;
  let inCdata = false;
  return body.split('\n').map((l, i) => {
    const wasInCdata = inCdata;
    for (let at = 0; ;) {
      const next = inCdata ? l.indexOf(']]>', at) : l.indexOf('<![CDATA[', at);
      if (next < 0) break;
      inCdata = !inCdata;
      at = next + 3;
    }
    return i > 0 && !wasInCdata && l.startsWith(strip) && l.slice(strip.length).trimStart().startsWith('<') ? l.slice(strip.length) : l;
  }).join('\n');
}

/**
 * The text of an independent item file: `rootTag`, the data types and images `body` uses from the parent, the
 * body at depth 1 and the `tail` lines (already indented).
 */
function itemFile(src: string, root: XNode, rootTag: string, body: string, tail: string[], eol: string, bom: string): string {
  // Images: the ones the item uses, renumbered from 1000 in order of use.
  const images = new Map<string, XNode>();
  for (const n of child(root, 'ImageDatas')?.children ?? []) if (n.name === 'ImageData' && n.attrs.Id) images.set(n.attrs.Id, n);
  const renumber = new Map<string, string>();
  for (const m of body.matchAll(/<ImageId>(\d+)<\/ImageId>|\sImageId="(\d+)"/g)) {
    const id = m[1] ?? m[2];
    if (images.has(id) && !renumber.has(id)) renumber.set(id, String(1000 + renumber.size));
  }
  body = body.replace(/(<ImageId>)(\d+)(<\/ImageId>)|(\sImageId=")(\d+)(")/g, (all, a, id1, b, c, id2, d) => {
    const to = renumber.get(id1 ?? id2);
    return !to ? all : id1 !== undefined ? a + to + b : c + to + d;
  });
  const imageLines = [...renumber].map(([from, to]) => '\t\t' + src.slice(images.get(from)!.start, images.get(from)!.end).replace(/^<ImageData Id="\d+"/, `<ImageData Id="${to}"`));

  // Data types: the ones the box refers to by GUID and the ones those refer to, in order of first use with a
  // type's own dependencies before it (TwinCAT's order).
  const types = typesByGuid(root);
  const used: XNode[] = [];
  const visit = (t: XNode) => {
    if (used.includes(t)) return;
    used.push(t); // placeholder against cycles, moved behind its dependencies below
    for (const m of src.slice(t.start, t.end).matchAll(GUID_REF)) { const d = types.get(m[1].toUpperCase()); if (d && d !== t) visit(d); }
    used.splice(used.indexOf(t), 1);
    used.push(t);
  };
  for (const m of body.matchAll(GUID_REF)) { const t = types.get(m[1].toUpperCase()); if (t) visit(t); }

  const out = ['<?xml version="1.0"?>', rootTag];
  if (used.length) out.push('\t<DataTypes>', ...used.map(t => '\t\t' + src.slice(t.start, t.end)), '\t</DataTypes>');
  if (imageLines.length) out.push('\t<ImageDatas>', ...imageLines, '\t</ImageDatas>');
  out.push('\t' + body, ...tail, '</TcSmItem>');
  return bom + out.join(eol).replace(/\r?\n/g, eol) + eol;
}

/** A reference to a data type; XML allows spaces around the '='. */
const GUID_REF = /GUID\s*=\s*"(\{[^"]+\})"/g;

function typesByGuid(root: XNode): Map<string, XNode> {
  const types = new Map<string, XNode>();
  for (const n of child(root, 'DataTypes')?.children ?? []) {
    const g = n.name === 'DataType' ? child(n, 'Name')?.attrs.GUID : undefined;
    if (g) types.set(g.toUpperCase(), n);
  }
  return types;
}

/** Removes the elements at the given ranges with their whole lines (indent and line break). */
function cutLines(src: string, ranges: { start: number; end: number }[]): string {
  let out = src;
  for (const r of [...ranges].sort((a, b) => b.start - a.start)) {
    const from = out.lastIndexOf('\n', r.start - 1) + 1;
    const nl = out.indexOf('\n', r.end);
    const to = nl < 0 ? out.length : nl + 1;
    out = /^[\t ]*$/.test(out.slice(from, r.start)) && /^[\t\r ]*$/.test(out.slice(r.end, nl < 0 ? out.length : nl)) ? out.slice(0, from) + out.slice(to) : out.slice(0, r.start) + out.slice(r.end);
  }
  return out;
}

/**
 * Drops the data types and images of an item file (or .tsproj) that nothing outside <DataTypes> / <ImageDatas> uses
 * any more (after a box moved out), as TwinCAT does when it saves. Images keep their ids.
 */
export function pruneUnused(text: string): string {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const src = bom ? text.slice(1) : text;
  const root = parseXml(src).children.find(c => !c.name.startsWith('?'));
  if (!root || (root.name !== 'TcSmItem' && root.name !== 'TcSmProject')) return text;
  const typesNode = child(root, 'DataTypes'), imagesNode = child(root, 'ImageDatas');
  if (!typesNode && !imagesNode) return text;
  const outside = (n: XNode | undefined) => (n ? [n] : []);
  const blocks = [...outside(typesNode), ...outside(imagesNode)].sort((a, b) => a.start - b.start);
  let rest = '';
  let at = 0;
  for (const b of blocks) { rest += src.slice(at, b.start); at = b.end; }
  rest += src.slice(at);

  const cuts: { start: number; end: number }[] = [];
  if (typesNode) {
    const types = typesByGuid(root);
    const keep = new Set<XNode>();
    const pending = [rest];
    while (pending.length) {
      for (const m of pending.pop()!.matchAll(GUID_REF)) {
        const t = types.get(m[1].toUpperCase());
        if (!t || keep.has(t)) continue;
        keep.add(t);
        pending.push(src.slice(t.start, t.end));
      }
    }
    const drop = typesNode.children.filter(n => n.name === 'DataType' && child(n, 'Name')?.attrs.GUID && !keep.has(n));
    if (drop.length && drop.length === typesNode.children.filter(n => n.name === 'DataType').length) cuts.push(typesNode);
    else cuts.push(...drop);
  }
  if (imagesNode) {
    const usedIds = new Set([...rest.matchAll(/<ImageId>(\d+)<\/ImageId>|\sImageId="(\d+)"/g)].map(m => m[1] ?? m[2]));
    const all = imagesNode.children.filter(n => n.name === 'ImageData');
    const drop = all.filter(n => n.attrs.Id && !usedIds.has(n.attrs.Id));
    if (drop.length && drop.length === all.length) cuts.push(imagesNode);
    else cuts.push(...drop);
  }
  return cuts.length ? bom + cutLines(src, cuts) : text;
}
