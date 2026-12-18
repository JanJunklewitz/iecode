import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CODE_RULES, checkCode, checkCodeView } from '../src/core/codeRules';
import { ConfigError, configFor, parseConfig } from '../src/core/iecodeConfig';
import { checkStructure } from '../src/core/structureRules';
import { FORMAT_DEFAULTS, formatObject, viewParts } from '../src/lang/format';
import { decode, hasXmlConflict } from '../src/model';

const ROOT = join(__dirname, '..', '..', '..', 'testdata', 'st-lint');
const PREFIXES = { FUNCTION_BLOCK: 'FB_', FUNCTION: 'F_', PROGRAM: 'P_' };

for (const name of readdirSync(ROOT).sort()) {
  test(`lint fixture ${name}`, () => {
    const dir = join(ROOT, name);
    const input = readdirSync(dir).find(f => f.startsWith('input.'))!;
    const xml = readFileSync(join(dir, input), 'utf8');
    const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as { structure: unknown[]; code: unknown[] };
    const structure = checkStructure(xml, input, { namingPrefixes: PREFIXES });
    assert.deepEqual(structure.map(f => ({ rule: f.rule, level: f.level, line: f.line + 1, col: f.col + 1 })), expected.structure);
    if (hasXmlConflict(xml) || structure.some(f => f.rule === 'xml-parse')) return;
    const code = checkCode(viewParts(decode(xml)), FORMAT_DEFAULTS);
    assert.deepEqual(code.map(f => ({
      rule: f.rule, level: f.level, section: `${`${f.part.kind} ${f.part.name}`.trim()} ${f.part.decl ? 'decl' : 'impl'}`, line: f.line + 1, col: f.col + 1,
    })), expected.code);
  });
}

test('every code rule has a fixture', () => {
  const seen = new Set(readdirSync(ROOT).flatMap(n => (JSON.parse(readFileSync(join(ROOT, n, 'expected.json'), 'utf8')) as { code: { rule: string }[] }).code.map(c => c.rule)));
  assert.deepEqual(CODE_RULES.map(r => r.id).filter(r => !seen.has(r)), []);
});

test('view positions point at the code', () => {
  const view = 'METHOD_HOST\n//---- IMPLEMENTATION ----\na := 1;\n//==== ACTION Go ====\n//---- IMPLEMENTATION ----\nb = 2;\n';
  const [f, ...rest] = checkCodeView(view, 'X.TcPOU');
  assert.equal(rest.length, 0);
  assert.deepEqual([f.rule, f.line, f.col, f.endCol, f.space], ['no-effect-statement', 5, 2, 3, 'view']);
});

test('formatObject keeps the BOM and an unchanged file byte for byte, and skips encrypted objects', () => {
  const xml = '﻿<?xml version="1.0"?>\r\n<TcPlcObject>\r\n  <GVL Name="G" Id="{a}">\r\n    <Declaration><![CDATA[var_global\r\na:int;\r\nend_var]]></Declaration>\r\n  </GVL>\r\n</TcPlcObject>';
  const r = formatObject(xml, FORMAT_DEFAULTS);
  assert.equal(r.text, xml.replace('var_global\r\na:int;\r\nend_var', 'VAR_GLOBAL\r\n    a : INT;\r\nEND_VAR'));
  assert.equal(formatObject(r.text, FORMAT_DEFAULTS).text, r.text);
  assert.equal(formatObject('TcEncryptedFile\u0001x', FORMAT_DEFAULTS).text, 'TcEncryptedFile\u0001x');
});

test('.iecode.json: values, unknown keys and wrong types', () => {
  const c = parseConfig('﻿{"format":{"indent":2,"alignDeclarations":false,"x":1},"lint":{"rules":{"empty-branch":"off"},"namingPrefixes":{"GVL":"G_"}}}', 'f');
  assert.deepEqual(c.format, { indent: 2, alignDeclarations: false, uppercaseKeywords: true });
  assert.deepEqual(c.lint, { rules: { 'empty-branch': 'off' }, namingPrefixes: { GVL: 'G_' } });
  assert.deepEqual(c.warnings, ['f: unknown key "format.x"']);
  assert.deepEqual(parseConfig('{}', 'f').format, FORMAT_DEFAULTS);
  for (const bad of ['{', '[]', '{"format":1}', '{"format":{"indent":0}}', '{"format":{"indent":"2"}}', '{"format":{"uppercaseKeywords":"yes"}}', '{"lint":{"rules":{"a":"fatal"}}}', '{"lint":{"namingPrefixes":{"a":1}}}'])
    assert.throws(() => parseConfig(bad, 'f'), ConfigError, bad);
});

test('the nearest .iecode.json applies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iecode-config-'));
  try {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, '.iecode.json'), '{"format":{"indent":2}}');
    writeFileSync(join(dir, 'a', '.iecode.json'), '{"format":{"indent":3}}');
    assert.equal(configFor(join(dir, 'x.TcPOU')).format.indent, 2);
    assert.equal(configFor(join(dir, 'a', 'b', 'x.TcPOU')).format.indent, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
