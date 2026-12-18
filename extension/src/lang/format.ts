// Formatter for Structured Text: indentation, spaces, aligned declarations, keyword case and blank lines.
// It never joins or splits lines and checks after every run that only whitespace and keyword case changed.
// Ported to C# in cli/src/IECode.Core/St/StFormatter.cs: keep both in step (testdata/st-format).

import { isEncrypted } from '../core/projects';
import { CONFLICT_RE, HEADER_RE, IMPL_RE, decode, encode } from '../model';
import { ELEMENTARY_TYPES, tokenize } from './lexer';
import { Frame, Info, Tok, endsOperand, isKeywordText, isTrivia, sectionTokens, structureOf } from './structure';

export interface FormatOptions {
  /** `auto`: a tab when the file's first indented line starts with one, else 4 spaces. */
  indent: 'auto' | 'tab' | number;
  alignDeclarations: boolean;
  uppercaseKeywords: boolean;
}
export const FORMAT_DEFAULTS: FormatOptions = { indent: 'auto', alignDeclarations: true, uppercaseKeywords: true };

/** `text` is the input when there is an error; `line` is 0-based in the given text. */
export interface FormatResult { text: string; error?: { message: string; line: number } }

/** One declaration or implementation of an object. */
export interface Part {
  kind: string;
  name: string;
  decl: boolean;
  text: string;
  /** First line of the part in the view. */
  line: number;
  /** false: the body is no ST (CFC, LD …) and only a placeholder. */
  st: boolean;
}

const OFF_RE = /^\/\/\s*iecode:format-off\b/i;
const ON_RE = /^\/\/\s*iecode:format-on\b/i;
const CALL_KEYWORDS = new Set(['__NEW', '__DELETE', '__QUERYINTERFACE', '__QUERYPOINTER', '__ISVALIDREF', '__CATCH', 'ARRAY']);
const SPACED_OPS = new Set([':=', '=>', '<>', '<=', '>=', '**', '+', '-', '*', '/', '<', '>', '=', '&']);
const TYPE_FOLLOWS = new Set([':', 'OF', 'TO', ')']);
/** Literals the lexer reads greedily (T#1s:…): what follows them keeps its distance. */
const DURATION = /^[A-Za-z_]+#.*[A-Za-z]/;

/** Lines from an `iecode:format-off` comment to the `format-on` comment (or the end), both included. */
function offRegions(toks: Tok[], lineCount: number): [number, number][] {
  const out: [number, number][] = [];
  let from = -1;
  toks.forEach((t, i) => {
    if (t.type !== 'comment' || i > 0 && toks[i - 1].endLine === t.line) return;     // only a comment on its own line
    if (from < 0 && OFF_RE.test(t.text)) from = t.line;
    else if (from >= 0 && ON_RE.test(t.text)) { out.push([from, t.line]); from = -1; }
  });
  if (from >= 0) out.push([from, lineCount - 1]);
  return out;
}

/** One indent level for a file: the configured one, or what its first indented line uses. */
export function indentUnit(parts: { text: string; decl: boolean }[], indent: FormatOptions['indent']): string {
  if (indent === 'tab') return '\t';
  if (typeof indent === 'number') return ' '.repeat(indent);
  for (const p of parts) {
    const toks = sectionTokens(p.text, p.decl);
    const off = offRegions(toks, p.text.split('\n').length);
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.col === 0 || i > 0 && toks[i - 1].endLine === t.line || off.some(([a, b]) => t.line >= a && t.line <= b)) continue;
      return p.text[t.offset - t.col] === '\t' ? '\t' : '    ';
    }
  }
  return '    ';
}

/** Space between two tokens on one line. `before`: the token before `a` (comments skipped), to tell a unary sign. */
function spaced(a: Tok, b: Tok, before: Tok | undefined, decl: boolean): boolean {
  const x = a.text, y = b.text;
  if (!b.gap && /\w$/.test(x) && /^\w/.test(y)) return false;     // never split what is written as one word
  if (y === ';' && x === ':') return true;
  if (y === ';' || y === ',' || y === ')' || y === ']') return false;
  if (x === '(' || x === '[') return false;
  if (isTrivia(a) || isTrivia(b)) return true;
  if (a.type === 'number' && DURATION.test(x) && (y === ':' || y === '.' || y === '..')) return b.gap;
  if (x === '#' || y === '#') return b.gap;
  if (x === '.' || x === '..' || y === '..') return false;
  if (y === '.' && endsOperand(a)) return false;
  if (y === '^') return false;
  if ((x === '+' || x === '-') && !endsOperand(before)) return y === '+' || y === '-';   // unary sign
  if (y === '(' || y === '[') {
    if (endsOperand(a) || CALL_KEYWORDS.has(a.kw)) return false;
    return true;
  }
  if (y === ':') return decl;
  if (x === ':' || x === ',' || x === ';' || SPACED_OPS.has(x) || SPACED_OPS.has(y)) return true;
  const known = (t: Tok) => t.type !== 'op' || /^(?:[\^)\]%.]|REF=|[SR]=)/i.test(t.text);
  return known(a) && known(b) ? true : b.gap;        // a character that is no ST stays as written
}

interface OutLine { text: string; row?: { colon: number; assign: number; comment: number } }

/** Pads name, type and trailing comment of adjacent declarations to common columns. */
function align(lines: OutLine[]): void {
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].row) continue;
    let end = i;
    while (end < lines.length && lines[end].row) end++;
    const rows = lines.slice(i, end).map(l => {
      const r = l.row!, body = r.comment < 0 ? l.text : l.text.slice(0, r.comment).trimEnd();
      return {
        line: l, name: body.slice(0, r.colon).trimEnd(),
        type: body.slice(r.colon + 1, r.assign < 0 ? undefined : r.assign).trim(),
        init: r.assign < 0 ? '' : body.slice(r.assign), comment: r.comment < 0 ? '' : l.text.slice(r.comment), out: '',
      };
    });
    const max = (ns: number[]) => ns.reduce((a, b) => Math.max(a, b), 0);
    const nameW = max(rows.map(r => r.name.length)), typeW = max(rows.filter(r => r.init).map(r => r.type.length));
    for (const r of rows) r.out = `${r.name.padEnd(nameW)} : ${r.init ? r.type.padEnd(typeW) + ' ' + r.init : r.type}`;
    const codeW = max(rows.filter(r => r.comment).map(r => r.out.length));
    for (const r of rows) r.line.text = r.comment ? `${r.out.padEnd(codeW)} ${r.comment}` : r.out;
    i = end - 1;
  }
}

/** Formats one declaration or implementation (LF line ends). */
export function formatSt(code: string, decl: boolean, options: FormatOptions, unit = indentUnit([{ text: code, decl }], options.indent)): FormatResult {
  const fail = (message: string, line: number): FormatResult => ({ text: code, error: { message, line } });
  const conflict = CONFLICT_RE.exec(code);
  if (conflict) return fail('unresolved merge conflict', code.slice(0, conflict.index).split('\n').length - 1);
  if (!code.trim()) return { text: code.includes('\n') ? '\n' : '' };
  const s = structureOf(code, decl);
  if (s.error) return fail(s.error.message, s.error.line);

  const { toks, info } = s;
  const src = code.split('\n');
  const regions = offRegions(toks, src.length);
  const out: OutLine[] = [];
  let lineIndent = 0, stmtIndent = 0;
  let prevSig: Tok | undefined, prevSig2: Tok | undefined;      // the last two tokens that are no comments or pragmas
  const nextSig = (i: number) => { let k = i + 1; while (k < toks.length && isTrivia(toks[k])) k++; return k; };

  /** Indent level of a line that starts with token i. */
  const levelOf = (i: number): number => {
    const t = toks[i], n: Info = info[i];
    const level = (f: Frame, o: number) => f.own + o;
    if (n.role === 'trivia') {
      const k = nextSig(i), next = info[k];
      if (next?.role === 'label' && next.start) return level(next.frame, 1);
      if (!n.start && next && (next.role === 'label' || next.role === 'labelEnd')) return stmtIndent;
      // a comment after a statement without its semicolon (a POU header) does not continue it
      if (n.start || !next || next.start) return level(n.frame, n.off);
      return stmtIndent + Math.max(1, n.depth);
    }
    if (n.start || n.role === 'head') return level(n.frame, n.role === 'head' ? 0 : n.off);
    if (n.role === 'label' || n.role === 'labelEnd') return stmtIndent;
    if (t.text === ')' || t.text === ']') {
      let closers = 0;
      for (let k = i; toks[k]?.line === t.line && (toks[k].text === ')' || toks[k].text === ']'); k++) closers++;
      return stmtIndent + n.depth - closers;
    }
    return stmtIndent + Math.max(1, n.depth);
  };
  const textOf = (t: Tok): string => {
    if (t.type === 'comment' || t.type === 'section') return t.text.startsWith('//') ? t.text.replace(/[ \t]+$/, '') : t.text;
    if (!options.uppercaseKeywords) return t.text;
    if (t.kw) return t.kw;
    return decl && t.type === 'ident' && ELEMENTARY_TYPES.has(t.upper) && prevSig && TYPE_FOLLOWS.has(prevSig.kw || prevSig.text) ? t.upper : t.text;
  };
  /** Keeps the statement and block indents up to date, whether the token is printed or inside a format-off region. */
  const track = (i: number, first: boolean) => {
    if (first) lineIndent = levelOf(i);
    if (info[i].role === 'open') info[i].frame.own = lineIndent;
    if (info[i].start && info[i].role !== 'trivia') stmtIndent = lineIndent;
    if (!isTrivia(toks[i])) { prevSig2 = prevSig; prevSig = toks[i]; }
  };

  for (let i = 0; i < toks.length;) {
    const prevLine = i ? toks[i - 1].endLine : -1;
    if (toks[i].line - prevLine > 1) out.push({ text: '' });
    const region = regions.find(r => r[0] === toks[i].line);
    if (region) {
      for (let l = region[0]; l <= region[1]; l++) out.push({ text: src[l] });
      for (; i < toks.length && toks[i].line <= region[1]; i++) track(i, i === 0 || toks[i].line > toks[i - 1].endLine);
      continue;
    }
    // one output line: every token that starts on the line its predecessor ends on
    const from = i;
    let text = '';
    const row = { colon: -1, assign: -1, comment: -1 };
    let depth = 0, multi = false;
    for (; i < toks.length && (i === from || toks[i].line === toks[i - 1].endLine); i++) {
      const t = toks[i];
      const before = prevSig === toks[i - 1] ? prevSig2 : prevSig;
      const piece = textOf(t);
      track(i, i === from);
      if (i === from) text = unit.repeat(Math.max(0, lineIndent));
      else if (spaced(toks[i - 1], t, before, decl)) text += ' ';
      if (t.text === '(' || t.text === '[') depth++;
      if (t.text === ')' || t.text === ']') depth--;
      if (!depth && row.colon < 0 && t.text === ':') row.colon = text.length;
      if (!depth && row.assign < 0 && (t.text === ':=' || t.upper === 'REF=')) row.assign = text.length;
      if (t.type === 'comment' && t.text.startsWith('//')) row.comment = text.length;
      if (t.endLine > t.line) multi = true;
      text += piece;
    }
    const line: OutLine = { text };
    const lastCode = toks.slice(from, i).reverse().find(t => t.type !== 'comment' || !t.text.startsWith('//'));
    const inVars = info[from].frame.type === 'VAR' || info[from].frame.type === 'STRUCT' || info[from].frame.type === 'UNION';
    if (options.alignDeclarations && decl && inVars && info[from].role === '' && info[from].start && !multi && row.colon > 0
      && lastCode?.text === ';' && toks.slice(from, i).filter(t => t.text === ';').length === 1) line.row = row;
    out.push(line);
  }
  align(out);
  // a section keeps its final line break (or its lack of one); blank lines before it go. A format-off region may end in one.
  const endsInRegion = regions.length > 0 && regions[regions.length - 1][1] === src.length - 1;
  const text = out.map(l => l.text).join('\n') + (code.endsWith('\n') && !endsInRegion || !endsInRegion && /\n[ \t]*$/.test(code) ? '\n' : '');

  const bad = text.split('\n').findIndex(l => HEADER_RE.test(l) || IMPL_RE.test(l));
  if (bad >= 0) return fail('a comment would become a section header of the ST view', 0);
  const changed = firstDifference(code, text);
  if (changed !== undefined) return fail('formatting would change the code (please report this)', changed);
  return { text };
}

/** Line of the first token that differs in more than keyword case or trailing spaces of a comment; undefined: same code. */
export function firstDifference(before: string, after: string): number | undefined {
  const a = tokenize(before, true), b = tokenize(after, true);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    if (!x || !y) return (x ?? a[a.length - 1])?.line ?? 0;
    const same = x.text === y.text
      || x.upper === y.upper && (isKeywordText(x.upper) || ELEMENTARY_TYPES.has(x.upper))
      || x.text.startsWith('//') && x.text.replace(/[ \t]+$/, '') === y.text;
    if (!same) return x.line;
  }
  return undefined;
}

/** The declarations and implementations of an ST view, in order. */
export function viewParts(view: string): Part[] {
  const lines = view.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const out: Part[] = [];
  let kind = 'MAIN', name = '', decl = true, st = true, from = 0;
  const flush = (to: number) => { if (to > from) out.push({ kind, name, decl, st, line: from, text: lines.slice(from, to).join('\n') }); };
  lines.forEach((l, i) => {
    const h = HEADER_RE.exec(l), m = h ? null : decl ? IMPL_RE.exec(l) : null;
    if (!h && !m) return;
    flush(i);
    from = i + 1;
    if (h) { kind = h[1]; name = h[2]; decl = true; st = true; } else { decl = false; st = !m![1]; }
  });
  flush(lines.length);
  return out;
}

export interface FormatViewResult { text: string; errors: { message: string; line: number }[] }

/** Formats every section of an ST view. A section that cannot be formatted stays as it is and is listed in `errors`. */
export function formatView(view: string, options: FormatOptions): FormatViewResult {
  const lf = view.replace(/\r\n/g, '\n');
  const lines = lf.split('\n');
  const parts = viewParts(lf).filter(p => p.st);
  const unit = indentUnit(parts, options.indent);
  const errors: FormatViewResult['errors'] = [];
  const out: string[] = [];
  let at = 0;
  for (const p of parts) {
    const r = formatSt(p.text, p.decl, options, unit);
    if (r.error) errors.push({ message: r.error.message, line: p.line + r.error.line });
    out.push(...lines.slice(at, p.line), r.text);
    at = p.line + p.text.split('\n').length;
  }
  out.push(...lines.slice(at));
  return { text: out.join('\n'), errors };
}

/** Formats an object file (raw XML, with or without BOM). Encrypted objects and unchanged files come back as they are. Throws when there is no ST view. */
export function formatObject(raw: string, options: FormatOptions): FormatViewResult {
  if (isEncrypted(raw)) return { text: raw, errors: [] };
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const xml = raw.slice(bom.length);
  const view = decode(xml);
  const r = formatView(view, options);
  return { text: r.text === view ? raw : bom + encode(xml, r.text), errors: r.errors };
}
