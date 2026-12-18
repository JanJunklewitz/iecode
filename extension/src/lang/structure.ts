// Block structure of one ST section (a declaration or an implementation): which token opens, continues or closes a block,
// where statements and CASE labels start. The formatter and the code rules both read it.
// Ported to C# in cli/src/IECode.Core/St/StStructure.cs: keep both in step (testdata/st-format, testdata/st-lint).

import { KEYWORDS, Token, tokenize } from './lexer';

export interface Tok extends Token {
  /** Keyword (upper case) when the token is used as one here, else ''. */
  kw: string;
  /** Whitespace between this token and the previous one on the same line. */
  gap: boolean;
  /** Line the token ends on (comments and pragmas can span lines). */
  endLine: number;
}

export interface Frame { type: string; open: number; header: boolean; labelled: boolean; hasElse: boolean; own: number }

/** open: starts a block · mid: ELSE, ELSIF … · head: THEN, DO, OF · close: END_… · label / labelEnd: CASE label and its colon. */
export type Role = '' | 'open' | 'mod' | 'mid' | 'head' | 'close' | 'label' | 'labelEnd' | 'trivia';

export interface Info {
  role: Role;
  /** The block the token belongs to; for open / mid / head / close the block itself. */
  frame: Frame;
  /** Indent levels of a statement here, relative to the block's own line. */
  off: number;
  /** First token of a statement (or of a block, branch, label). */
  start: boolean;
  /** Open brackets before this token. */
  depth: number;
}

export interface Structure { toks: Tok[]; info: Info[]; error?: { message: string; line: number } }

const EXTRA_KEYWORDS = new Set(['__TRY', '__CATCH', '__FINALLY', '__ENDTRY']);
export const isKeywordText = (upper: string) => KEYWORDS.has(upper) || EXTRA_KEYWORDS.has(upper);
/** Keywords of declarations only: in an implementation (or as the name of a variable) they are ordinary names. */
const DECL_ONLY = new Set(['ABSTRACT', 'FINAL', 'INTERNAL', 'PRIVATE', 'PROTECTED', 'PUBLIC', 'ACTION', 'METHOD', 'PROPERTY', 'INTERFACE',
  'PROGRAM', 'TYPE', 'AT', 'REF']);
const NAME_FOLLOW = new Set([',', ':=', ')', ':', ';']);
const VAR_BLOCKS = new Set(['VAR', 'VAR_INPUT', 'VAR_OUTPUT', 'VAR_IN_OUT', 'VAR_GLOBAL', 'VAR_TEMP', 'VAR_STAT', 'VAR_INST', 'VAR_EXTERNAL', 'VAR_CONFIG']);
const VAR_MODIFIERS = new Set(['CONSTANT', 'RETAIN', 'PERSISTENT']);
const END_POU = new Set(['END_FUNCTION', 'END_FUNCTION_BLOCK', 'END_INTERFACE', 'END_METHOD', 'END_PROGRAM', 'END_PROPERTY', 'END_ACTION']);
const OPENERS = new Set(['IF', 'CASE', 'FOR', 'WHILE', 'REPEAT', '__TRY']);
const CLOSERS: Record<string, string> = {
  END_IF: 'IF', END_CASE: 'CASE', END_FOR: 'FOR', END_WHILE: 'WHILE', END_REPEAT: 'REPEAT', __ENDTRY: '__TRY',
  END_VAR: 'VAR', END_STRUCT: 'STRUCT', END_UNION: 'UNION', END_TYPE: 'TYPE',
};
const HEADS: Record<string, string[]> = { THEN: ['IF'], DO: ['FOR', 'WHILE'], OF: ['CASE'] };
const MIDS: Record<string, string[]> = { ELSE: ['IF', 'CASE'], ELSIF: ['IF'], UNTIL: ['REPEAT'], __CATCH: ['__TRY'], __FINALLY: ['__TRY'] };

export const isTrivia = (t: Token) => t.type === 'comment' || t.type === 'pragma' || t.type === 'section';

/** A value ends with this token, so a following + or - is binary and a following ( is a call. */
export const endsOperand = (t: Tok | undefined) => !!t && !t.kw
  ? t.type === 'ident' || t.type === 'keyword' || t.type === 'number' || t.type === 'string' || t.text === ')' || t.text === ']' || t.text === '^'
  : t?.kw === 'TRUE' || t?.kw === 'FALSE' || t?.kw === 'THIS' || t?.kw === 'SUPER';

/** Tokens of a section. What the lexer splits but must stay together (%I*, E_State#Run, `a b`, REF=, S=, R=) is one token. */
export function sectionTokens(code: string, decl: boolean): Tok[] {
  const raw = tokenize(code, true);
  const out: Tok[] = [];
  const end = (t: Token) => t.offset + t.text.length;
  const adjacent = (i: number) => i < raw.length && end(raw[i - 1]) === raw[i].offset;
  let prev: Tok | undefined;                        // previous token that is no comment or pragma
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    let last = i;
    let type = t.type;
    if (t.text === '`') {                            // `quoted name`
      let k = i + 1;
      while (k < raw.length && raw[k].text !== '`' && raw[k].line === t.line) k++;
      if (raw[k]?.text === '`' && raw[k].line === t.line) { last = k; type = 'ident'; }
    } else if (t.text === '%') {
      while (adjacent(last + 1) && /^[\w.*]+$/.test(raw[last + 1].text)) last++;
      if (last > i) type = 'number';
    } else if (t.type === 'ident' && raw[i + 1]?.text === '#' && adjacent(i + 1)) {
      while (raw[last + 1]?.text === '#' && adjacent(last + 1) && adjacent(last + 2) && !isTrivia(raw[last + 2])) {
        last += 2;
        if ((raw[last].text === '-' || raw[last].text === '+') && adjacent(last + 1)) last++;
      }
      if (last > i) type = 'number';
    } else if (raw[i + 1]?.text === '=' && adjacent(i + 1) && ['REF', 'S', 'R'].includes(t.upper) && endsOperand(prev)) {
      last = i + 1;
      type = 'op';
    }
    const text = last > i ? code.slice(t.offset, end(raw[last])) : t.text;
    const before = i > 0 ? raw[i - 1] : undefined;
    const tok: Tok = {
      ...t, type, text, upper: text.toUpperCase(), kw: '',
      gap: !!before && end(before) !== t.offset,
      endLine: t.line + (isTrivia(t) ? text.split('\n').length - 1 : 0),
    };
    if (last === i && prev?.text !== '.' && (t.type === 'keyword' || t.type === 'ident') && isKeywordText(t.upper)) {
      let n = i + 1;
      while (n < raw.length && isTrivia(raw[n])) n++;
      const name = DECL_ONLY.has(t.upper) && (!decl || NAME_FOLLOW.has(raw[n]?.text));
      if (!name) tok.kw = t.upper;
    }
    out.push(tok);
    if (!isTrivia(tok)) prev = tok;
    i = last;
  }
  return out;
}

/** Why a comment, pragma or string is not terminated, or undefined. */
function unterminated(t: Tok): string | undefined {
  if (t.type === 'comment' && t.text.startsWith('(*')) {
    let depth = 0;
    for (let k = 0; k < t.text.length;) {
      if (t.text.startsWith('(*', k)) { depth++; k += 2; } else if (t.text.startsWith('*)', k)) { depth--; k += 2; } else k++;
    }
    return depth ? 'comment is not closed' : undefined;
  }
  if (t.type === 'pragma') return t.text.endsWith('}') ? undefined : 'pragma is not closed';
  if (t.type === 'string') {
    let k = 1;
    while (k < t.text.length && t.text[k] !== t.text[0] && t.text[k] !== '\n') k += t.text[k] === '$' ? 2 : 1;
    return k === t.text.length - 1 && t.text[k] === t.text[0] ? undefined : 'string is not closed';
  }
  return undefined;
}

/** A CASE label starts here: only names, numbers, commas, ranges and signs up to a colon. */
function labelAhead(toks: Tok[], i: number): boolean {
  for (let k = i; k < toks.length; k++) {
    const t = toks[k];
    if (isTrivia(t)) continue;
    if (t.text === ':') return k > i;
    if (t.kw && t.kw !== 'TRUE' && t.kw !== 'FALSE') return false;
    if (t.type === 'op' && ![',', '..', '.', '-', '+'].includes(t.text)) return false;
  }
  return false;
}

export function structureOf(code: string, decl: boolean): Structure {
  const toks = sectionTokens(code, decl);
  const info: Info[] = [];
  const frame = (type: string, open: number): Frame => ({ type, open, header: false, labelled: false, hasElse: false, own: 0 });
  const root = frame('', -1);
  const stack: Frame[] = [root];
  const top = () => stack[stack.length - 1];
  const brackets: string[] = [];
  let inStmt = false, inLabel = false, catchParen = false;
  /** Levels of a statement inside the current block. */
  const off = () => { const f = top(); return f === root || f.type === 'TYPE' ? 0 : f.type === 'CASE' && f.labelled && !f.hasElse ? 2 : 1; };
  const fail = (message: string, t: Tok): Structure => ({ toks, info, error: { message, line: t.line } });

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const open = unterminated(t);
    if (open) return fail(open, t);
    const add = (role: Role, f: Frame, o: number, start: boolean) => info.push({ role, frame: f, off: o, start, depth: brackets.length });
    if (isTrivia(t)) { add('trivia', top(), off(), !inStmt); continue; }

    const kw = t.kw;
    const closes = CLOSERS[kw];
    const boundary = closes || MIDS[kw] || HEADS[kw] && !decl || !decl && OPENERS.has(kw) || decl && VAR_BLOCKS.has(kw);
    if (boundary && brackets.length) return fail(`'${brackets[brackets.length - 1]}' is not closed before ${kw}`, t);

    if (closes) {
      const f = top();
      if (f.type !== closes || f.header) return fail(`${kw} without ${closes}`, t);
      add('close', f, 0, true);
      stack.pop();
      inStmt = false;
      continue;
    }
    if (!decl && OPENERS.has(kw)) {
      if (top().header) return fail(`${kw} inside the condition of ${top().type}`, t);
      const f = frame(kw, i);
      info.push({ role: 'open', frame: f, off: off(), start: true, depth: 0 });
      stack.push(f);
      f.header = inStmt = kw !== 'REPEAT' && kw !== '__TRY';
      continue;
    }
    if (!decl && MIDS[kw]) {
      const f = top();
      if (!MIDS[kw].includes(f.type) || f.header || f.hasElse && f.type !== '__TRY') return fail(`${kw} without ${MIDS[kw][0]}`, t);
      add('mid', f, 0, true);
      if (kw === 'ELSE') f.hasElse = true;
      f.header = kw === 'ELSIF';
      inStmt = kw === 'ELSIF' || kw === 'UNTIL';
      catchParen = kw === '__CATCH';
      continue;
    }
    if (!decl && HEADS[kw]) {
      const f = top();
      if (!HEADS[kw].includes(f.type) || !f.header) return fail(`${kw} without ${HEADS[kw][0]}`, t);
      add('head', f, 0, false);
      f.header = inStmt = false;
      continue;
    }
    if (decl && VAR_BLOCKS.has(kw)) {
      if (top() !== root) return fail(`${kw} inside ${top().type}`, t);
      const f = frame('VAR', i);
      info.push({ role: 'open', frame: f, off: off(), start: true, depth: 0 });
      stack.push(f);
      inStmt = false;
      while (i + 1 < toks.length && (isTrivia(toks[i + 1]) && toks[i + 1].line === toks[i].line || VAR_MODIFIERS.has(toks[i + 1].kw))) {
        i++;
        const bad = unterminated(toks[i]);
        if (bad) return fail(bad, toks[i]);
        add(isTrivia(toks[i]) ? 'trivia' : 'mod', f, isTrivia(toks[i]) ? 1 : 0, false);
      }
      continue;
    }
    if (decl && (kw === 'TYPE' || kw === 'STRUCT' || kw === 'UNION')) {
      if (kw === 'TYPE' ? top() !== root : top().type !== 'TYPE' || top().header) return fail(`${kw} is not expected here`, t);
      const f = frame(kw, i);
      info.push({ role: 'open', frame: f, off: off(), start: true, depth: 0 });
      stack.push(f);
      f.header = inStmt = kw === 'TYPE';
      continue;
    }
    if (decl && END_POU.has(kw)) { add('', top(), 0, true); inStmt = false; continue; }

    if (t.text === ';') {
      if (brackets.length) return fail(`'${brackets[brackets.length - 1]}' is not closed`, t);
      if (top().header) return fail(`';' inside the header of ${top().type}`, t);
      add('', top(), off(), !inStmt);
      inStmt = inLabel = false;
      continue;
    }
    const start = !inStmt && !catchParen;
    if (start && !decl && top().type === 'CASE' && !top().hasElse && labelAhead(toks, i)) { inLabel = true; top().labelled = true; }
    if (inLabel) {
      if (t.text === ':') { add('labelEnd', top(), 1, false); inLabel = inStmt = false; continue; }
      add('label', top(), 1, start);
      inStmt = true;
      continue;
    }
    add('', top(), off(), start);
    if (!catchParen) inStmt = true;
    if (t.text === '(' || t.text === '[') brackets.push(t.text);
    else if (t.text === ')' || t.text === ']') {
      if (brackets.pop() !== (t.text === ')' ? '(' : '[')) return fail(`'${t.text}' without an opening bracket`, t);
      if (catchParen && !brackets.length) { catchParen = false; inStmt = false; }
    } else if (catchParen && !brackets.length) { catchParen = false; inStmt = true; }
    else if (decl && t.text === ':' && !brackets.length && top().type === 'TYPE' && top().header) top().header = inStmt = false;
    else if (!decl && t.text === ':' && !brackets.length) inStmt = false;       // jump label
  }
  const last = toks[toks.length - 1];
  if (brackets.length) return fail(`'${brackets[brackets.length - 1]}' is not closed`, last);
  if (stack.length > 1) return fail(`${toks[top().open].kw} is not closed`, toks[top().open]);
  return { toks, info };
}
