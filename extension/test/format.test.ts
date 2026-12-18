import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { FORMAT_DEFAULTS, FormatOptions, firstDifference, formatSt, formatView, indentUnit, viewParts } from '../src/lang/format';
import { tokenize } from '../src/lang/lexer';
import { decode, encode } from '../src/model';

const ROOT = join(__dirname, '..', '..', '..', 'testdata', 'st-format');
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

interface Case { name: string; input: string; decl: boolean; options: FormatOptions; expected?: string; error?: unknown }
const cases: Case[] = readdirSync(ROOT).sort().map(name => {
  const d = join(ROOT, name);
  const { decl, ...rest } = existsSync(join(d, 'options.json')) ? JSON.parse(read(join(d, 'options.json'))) as Partial<FormatOptions> & { decl?: boolean } : { decl: false };
  return {
    name, input: read(join(d, 'input.st')), decl: !!decl, options: { ...FORMAT_DEFAULTS, ...rest },
    ...(existsSync(join(d, 'error.json')) ? { error: JSON.parse(read(join(d, 'error.json'))) } : { expected: read(join(d, 'expected.st')) }),
  };
});

for (const c of cases) {
  test(`format fixture ${c.name}`, () => {
    const r = formatSt(c.input, c.decl, c.options);
    if (c.error) { assert.deepEqual(r.error, c.error); assert.equal(r.text, c.input); return; }
    assert.equal(r.error, undefined);
    assert.equal(r.text, c.expected);
    assert.equal(formatSt(r.text, c.decl, c.options).text, r.text, 'formatting twice gives the same result');
  });
}

/** Small deterministic generator (mulberry32), so a failure can be repeated. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the layout of the input does not matter: scrambled spaces give the same result', () => {
  for (const c of cases) {
    // these keep some of the spaces as they are written
    if (c.expected === undefined || ['format-off', 'literals', 'unknown-characters'].includes(c.name)) continue;
    const options = { ...c.options, indent: c.options.indent === 'auto' ? 4 : c.options.indent };
    const expected = formatSt(c.input, c.decl, options).text;
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = random(seed);
      const toks = tokenize(expected, true);
      let text = '', at = 0;
      for (const t of toks) {
        const between = expected.slice(at, t.offset);
        const gap = ['', ' ', '  ', '\t', '   '];
        const sp = (min: number) => gap[min + Math.floor(rnd() * (gap.length - min))];
        // a gap stays a gap (the tokens must not merge), none stays none; line breaks stay
        text += between.includes('\n') ? between.replace(/[ \t]+$/, '').split('\n').map((l, i, a) => l + (i < a.length - 1 ? sp(0) : '')).join('\n') + sp(0)
          : at === 0 ? sp(0) : between ? sp(1) : '';
        text += t.text;
        at = t.offset + t.text.length;
      }
      text += expected.slice(at);
      assert.equal(formatSt(text, c.decl, options).text, expected, `${c.name}, seed ${seed}:\n${text}`);
    }
  }
});

test('the check after formatting accepts only keyword case and trailing spaces of comments', () => {
  assert.equal(firstDifference('if a then // x  \nend_if', 'IF a THEN // x\nEND_IF'), undefined);
  assert.equal(firstDifference('a := b;\nc := d;', 'a := b;\nC := d;'), 1);
  assert.equal(firstDifference('a := b;', 'a := b'), 0);
  assert.equal(firstDifference("s := 'a b';", "s := 'a  b';"), 0);
  assert.equal(firstDifference('a := 1;', 'a := 1 1;'), 0);
});

test('auto indent: the first indented code line decides, comments and format-off regions do not', () => {
  assert.equal(indentUnit([{ text: 'a;\n\tb;', decl: false }], 'auto'), '\t');
  assert.equal(indentUnit([{ text: 'a;\n  b;\n\tc;', decl: false }], 'auto'), '    ');
  assert.equal(indentUnit([{ text: '(* a\n  b *)\n\tc;', decl: false }], 'auto'), '\t');
  assert.equal(indentUnit([{ text: '// iecode:format-off\n  b;\n// iecode:format-on', decl: false }, { text: '\tc;', decl: false }], 'auto'), '\t');
  assert.equal(indentUnit([], 'auto'), '    ');
  assert.equal(indentUnit([], 2), '  ');
});

const SAMPLE = read(join(__dirname, '..', '..', 'samples', 'FB_Motor.TcPOU'));

test('viewParts lists declarations and implementations with their lines', () => {
  const view = decode(SAMPLE);
  const lines = view.split('\n');
  const parts = viewParts(view);
  for (const p of parts) assert.equal(lines.slice(p.line, p.line + p.text.split('\n').length).join('\n'), p.text);
  assert.deepEqual(parts.map(p => `${p.kind} ${p.name} ${p.decl ? 'decl' : 'impl'}`), [
    'MAIN  decl', 'MAIN  impl', 'METHOD Start decl', 'METHOD Start impl', 'PROPERTY Speed decl', 'GET Speed decl', 'GET Speed impl', 'ACTION Reset impl', 'METHOD Diagram decl',
  ]);
});

test('formatView: sections stay apart, a bad one is reported and left alone', () => {
  const view = decode(SAMPLE).replace('bEnable := TRUE;', 'if bEnable then').replace('_fSpeed := 0;', '_fSpeed:=0;');
  const r = formatView(view, FORMAT_DEFAULTS);
  assert.equal(r.errors.length, 1);
  assert.equal(view.split('\n')[r.errors[0].line], 'if bEnable then');
  assert.ok(r.text.includes('\nif bEnable then\n'));
  assert.ok(r.text.includes('\n_fSpeed := 0;\n'));
  assert.equal(formatView(r.text, FORMAT_DEFAULTS).text, r.text);
});

test('formatted view saved into the XML: CRLF, the split ]]> and the CFC body survive, formatting again changes nothing', () => {
  const xml = SAMPLE.replace(/\n/g, '\r\n');
  const once = encode(xml, formatView(decode(xml), FORMAT_DEFAULTS).text);
  assert.notEqual(once, xml);
  assert.ok(!/[^\r]\n/.test(once));
  assert.ok(once.includes("'a]]]]><![CDATA[>b'"));
  assert.ok(once.includes('<XmlArchive>...</XmlArchive>'));
  assert.equal(encode(once, formatView(decode(once), FORMAT_DEFAULTS).text), once);
});
