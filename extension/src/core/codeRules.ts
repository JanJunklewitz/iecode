// Rules for Structured Text that need only the tokens of one object: no symbol index, so the iecode CLI runs them as well.
// Ported to C# in cli/src/IECode.Core/St/CodeRules.cs: keep both in step (testdata/st-lint).

import { FormatOptions, Part, formatSt, indentUnit, viewParts } from '../lang/format';
import { Frame, Structure, Tok, isTrivia, sectionTokens, structureOf } from '../lang/structure';
import { CONFLICT_RE } from '../model';
import { Finding, Level, RuleInfo, textVersion } from './findings';

export const CODE_RULES: RuleInfo[] = [
  { id: 'no-effect-statement', description: 'A comparison used as a statement (a = b;): := was probably meant', level: 'warning' },
  { id: 'unused-variable', description: 'A VAR or VAR_TEMP of a method or function that is never used', level: 'warning' },
  { id: 'real-equality', description: 'A REAL or LREAL compared with = or <>', level: 'warning' },
  { id: 'empty-branch', description: 'A branch or loop without statement or comment', level: 'info' },
  { id: 'empty-statement', description: 'A stray semicolon', level: 'info' },
  { id: 'case-without-else', description: 'A CASE without ELSE', level: 'hint' },
  { id: 'not-formatted', description: 'The formatter would change the section (off by default)', level: 'off' },
];

/** Positions are 0-based within the text of the part. */
export interface CodeFinding { rule: string; level: Level; message: string; part: Part; line: number; col: number; endCol: number }

const IGNORE_RE = /iecode:ignore\s+([\w-]+(?:\s*,\s*[\w-]+)*)/gi;
const ASSIGN_RE = /^(?::=|=>|(?:REF|S|R)=)$/i;
const REAL_LITERAL = /^(?:L?REAL#.+|[0-9_]+\.[0-9_]+(?:E[+-]?[0-9]+)?|[0-9_]+E[+-]?[0-9]+)$/i;

interface Variable { tok: Tok; scope: string; type: string; located: boolean }

/** Variables of the VAR blocks of a declaration. */
function variables(s: Structure): Variable[] {
  const out: Variable[] = [];
  const { toks, info } = s;
  for (let i = 0; i < toks.length; i++) {
    const n = info[i];
    if (!n.start || n.role !== '' || n.frame.type !== 'VAR' || toks[i].text === ';') continue;
    const names: Tok[] = [];
    let located = false, k = i, type = '';
    for (; k < toks.length && toks[k].text !== ':' && toks[k].text !== ';'; k++) {
      if (isTrivia(toks[k]) || toks[k].text === ',') continue;
      if (toks[k].kw === 'AT') located = true; else if (!located) names.push(toks[k]);
    }
    if (toks[k]?.text !== ':') continue;
    for (k++; k < toks.length && toks[k].text !== ';' && toks[k].text !== ':='; k++) if (!isTrivia(toks[k])) type += (type ? ' ' : '') + toks[k].upper;
    for (const tok of names) out.push({ tok, scope: toks[n.frame.open].kw, type, located });
  }
  return out;
}

type Report = (rule: string, t: Tok, message: string) => void;

/** Empty branches, stray semicolons, CASE without ELSE. */
function checkBlocks(s: Structure, report: Report): void {
  interface Body { frame?: Frame; owner?: Tok; what: string; statements: number; strays: Tok[]; comment: boolean }
  const { toks, info } = s;
  const body = (what: string, frame?: Frame, owner?: Tok): Body => ({ frame, owner, what, statements: 0, strays: [], comment: false });
  const stack: Body[] = [body('')];
  const top = () => stack[stack.length - 1];
  const finish = (b: Body) => {
    // a lone semicolon says "nothing to do here" on purpose
    for (const t of b.statements ? b.strays : b.strays.slice(1)) report('empty-statement', t, 'Empty statement: stray semicolon');
    if (b.owner && !b.statements && !b.strays.length && !b.comment) report('empty-branch', b.owner, `Empty ${b.what}: no statement and no comment`);
  };
  const end = (f: Frame) => { if (top().frame === f) finish(stack.pop()!); };
  let branch: Tok | undefined;        // IF, ELSIF, FOR …: where the body after THEN / DO belongs
  let label: Tok | undefined;
  let closed = false;                 // the last token closed a block, so a semicolon belongs to it
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], n = info[i], f = n.frame;
    if (n.role === 'trivia') { top().comment = true; continue; }
    const afterClose = closed;
    closed = n.role === 'close';
    if (n.role === 'open') {
      top().statements++;
      if (f.type === 'REPEAT' || f.type === '__TRY') stack.push(body(`${f.type} block`, f, t));
    } else if (n.role === 'mid') {
      end(f);
      if (t.kw === 'ELSE' || t.kw === '__CATCH' || t.kw === '__FINALLY') stack.push(body(`${t.kw} branch`, f, t));
    } else if (n.role === 'head') {
      if (t.kw !== 'OF') stack.push(body(t.kw === 'DO' ? `${f.type} loop` : `${branch?.kw ?? f.type} branch`, f, branch));
    } else if (n.role === 'label') {
      if (n.start) { end(f); label = t; }
    } else if (n.role === 'labelEnd') stack.push(body('CASE branch', f, label));
    else if (n.role === 'close') {
      end(f);
      if (f.type === 'CASE' && !f.hasElse) report('case-without-else', toks[f.open], 'CASE without ELSE: other values are ignored silently');
    } else if (n.start) {
      if (t.text !== ';') top().statements++;
      else if (!afterClose) top().strays.push(t);
    }
    if (t.kw === 'ELSIF' && n.role === 'mid' || n.role === 'open') branch = t;
  }
  while (stack.length) finish(stack.pop()!);
}

/** `a = b;` */
function checkNoEffect(s: Structure, report: Report): void {
  const { toks, info } = s;
  for (let i = 0; i < toks.length; i++) {
    if (!info[i].start || info[i].role !== '' || toks[i].text === ';') continue;
    let compare: Tok | undefined, assigns = false;
    for (let k = i; k < toks.length && toks[k].text !== ';' && (k === i || !info[k].start); k++) {
      if (info[k].depth || isTrivia(toks[k])) continue;
      if (ASSIGN_RE.test(toks[k].text)) assigns = true;
      else if (toks[k].text === '=') compare ??= toks[k];
    }
    if (compare && !assigns) report('no-effect-statement', compare, 'This comparison has no effect. Use := to assign');
  }
}

function checkRealEquality(s: Structure, types: Map<string, string>, report: Report): void {
  const toks = s.toks.filter(t => !isTrivia(t));
  const isReal = (t: Tok | undefined) => !!t && (REAL_LITERAL.test(t.text) || !t.kw && /^L?REAL$/.test(types.get(t.upper) ?? ''));
  for (let i = 1; i < toks.length; i++) {
    if (toks[i].text !== '=' && toks[i].text !== '<>') continue;
    const left = toks[i - 2]?.text === '.' ? undefined : toks[i - 1];
    const k = toks[i + 1]?.text === '-' || toks[i + 1]?.text === '+' ? i + 2 : i + 1;
    const right = ['.', '(', '[', '^'].includes(toks[k + 1]?.text) ? undefined : toks[k];
    const hit = isReal(left) ? left : isReal(right) ? right : undefined;
    if (hit) report('real-equality', toks[i], `REAL value ${hit.text} compared with ${toks[i].text}: compare with a tolerance instead`);
  }
}

/** The rules for all sections of one object. `format`: check `not-formatted` with these options. */
export function checkCode(parts: Part[], format?: FormatOptions): CodeFinding[] {
  const out: CodeFinding[] = [];
  const usable = parts.filter(p => p.st && !CONFLICT_RE.test(p.text));
  const decls = new Map<Part, Structure>();
  for (const p of usable) if (p.decl) { const s = structureOf(p.text, true); if (!s.error) decls.set(p, s); }
  const declOf = (p: Part) => usable.find(d => d.decl && d.kind === p.kind && d.name === p.name);
  const typesIn = (p: Part | undefined) => (p && decls.has(p) ? variables(decls.get(p)!) : []).map(v => [v.tok.upper, v.type] as const);
  const main = usable.find(p => p.decl && p.kind === 'MAIN');
  const unit = format && indentUnit(parts.filter(p => p.st), format.indent);

  for (const p of usable) {
    const ignored = new Map<number, Set<string>>();
    const found: CodeFinding[] = [];
    const all = sectionTokens(p.text, p.decl);
    all.forEach((t, i) => {
      if (t.type !== 'comment') return;
      for (const m of t.text.matchAll(IGNORE_RE)) {
        const alone = i === 0 || all[i - 1].endLine !== t.line;
        for (const l of alone ? [t.endLine, t.endLine + 1] : [t.endLine])
          ignored.set(l, new Set([...ignored.get(l) ?? [], ...m[1].toLowerCase().split(/\s*,\s*/)]));
      }
    });
    const add = (rule: string, message: string, line: number, col: number, endCol: number) => {
      if (!ignored.get(line)?.has(rule)) found.push({ rule, level: CODE_RULES.find(r => r.id === rule)!.level as Level, message, part: p, line, col, endCol });
    };
    const report: Report = (rule, t, message) => add(rule, message, t.line, t.col, t.col + t.text.length);

    if (format) {
      const r = formatSt(p.text, p.decl, format, unit);
      if (!r.error && r.text !== p.text) {
        const a = p.text.split('\n'), b = r.text.split('\n');
        const line = Math.min(a.findIndex((l, i) => l !== b[i]) >>> 0, a.length - 1);
        add('not-formatted', 'Not formatted', line, 0, a[line].length);
      }
    }
    if (p.decl) {
      const s = decls.get(p);
      const isFunction = p.kind === 'MAIN' && s?.toks.find(t => !isTrivia(t))?.kw === 'FUNCTION';
      const impl = usable.find(x => !x.decl && x.kind === p.kind && x.name === p.name);
      if (s && impl && (p.kind === 'METHOD' || isFunction)) {
        const uses = new Map<string, number>();
        for (const t of [...s.toks, ...sectionTokens(impl.text, false)]) if (!t.kw) uses.set(t.upper, (uses.get(t.upper) ?? 0) + 1);
        for (const v of variables(s))
          if ((v.scope === 'VAR' || v.scope === 'VAR_TEMP') && !v.located && uses.get(v.tok.upper) === 1)
            report('unused-variable', v.tok, `${v.tok.text} is never used`);
      }
    } else {
      const s = structureOf(p.text, false);
      if (!s.error) {
        checkBlocks(s, report);
        checkNoEffect(s, report);
        checkRealEquality(s, new Map([...typesIn(main), ...typesIn(declOf(p))]), report);
      }
    }
    out.push(...found.sort((a, b) => a.line - b.line || a.col - b.col || (a.rule < b.rule ? -1 : 1)));
  }
  return out;
}

/** The findings with positions in the ST view. */
export function checkCodeView(view: string, file: string, format?: FormatOptions): Finding[] {
  const version = textVersion(view);
  return checkCode(viewParts(view), format).map(f => ({
    rule: f.rule, level: f.level, message: f.message, file, space: 'view', version,
    line: f.part.line + f.line, col: f.col, endLine: f.part.line + f.line, endCol: f.endCol,
  }));
}
