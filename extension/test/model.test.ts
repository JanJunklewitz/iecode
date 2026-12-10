import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { decode, encode, hasXmlConflict, viewOffset, ConflictError, sectionsOfXml } from '../src/model';
import { parseXml } from '../src/xml';

const dir = join(__dirname, '..', '..', 'samples');
const load = (f: string) => readFileSync(join(dir, f), 'utf8');
const pou = load('FB_Motor.TcPOU');

test('unchanged view round-trips byte-identical for every sample', () => {
  for (const f of readdirSync(dir)) {
    const xml = load(f);
    assert.equal(encode(xml, decode(xml)), xml, f);
  }
});

test('view shows ST only, splits "]]>" CDATA transparently', () => {
  const v = decode(pou);
  assert.ok(!v.includes('<![CDATA['));
  assert.ok(v.includes("sInfo : STRING := 'a]]>b';"));
  assert.ok(v.includes('//==== GET Speed ===='));
  assert.ok(v.includes('(CFC, read-only'));
});

test('editing one method only touches that CDATA and its LineIds', () => {
  const v = decode(pou).replace('Start := TRUE;', 'Start := bRunning;');
  const out = encode(pou, v);
  assert.ok(out.includes('Start := bRunning;'));
  assert.ok(!out.includes('<LineIds Name="FB_Motor.Start">'));
  assert.ok(out.includes('<LineIds Name="FB_Motor">'));
  assert.ok(out.includes('{a1b2c3d4-0000-0000-0000-000000000001}'), 'GUID kept');
  assert.ok(out.includes('FolderPath="Internal\\"'), 'folder kept');
  assert.ok(out.includes('<XmlArchive>...</XmlArchive>'), 'CFC kept');
  assert.ok(!out.includes('\r\n'.repeat(2) + '  </POU>'));
  assert.ok(!/[^\r]\n/.test(out), 'CRLF preserved');
  assert.equal(decode(out), v);
});

test('adding method, action and setter creates elements with new GUIDs', () => {
  const v = decode(pou) +
    '//==== METHOD Stop ====\nMETHOD Stop\n//---- IMPLEMENTATION ----\nbEnable := FALSE;\n' +
    '//==== SET Speed ====\nVAR\nEND_VAR\n//---- IMPLEMENTATION ----\n_fSpeed := Speed;\n' +
    '//==== ACTION Init ====\n//---- IMPLEMENTATION ----\n_fSpeed := 0;\n';
  const out = encode(pou, v);
  parseXml(out);
  assert.match(out, /<Method Name="Stop" Id="\{[0-9a-f-]{36}\}">/);
  assert.match(out, /<Set Name="Set" Id=/);
  assert.match(out, /<Action Name="Init"/);
  assert.ok(out.indexOf('<Method Name="Stop"') < out.indexOf('<LineIds'), 'inserted before LineIds');
  assert.ok(out.indexOf('<Set Name="Set"') < out.indexOf('</Property>'));
  assert.equal(encode(out, decode(out)), out, 'stable after insert');
});

test('removing a property removes accessors and their LineIds', () => {
  const v = decode(pou).replace(/\/\/==== PROPERTY Speed ====[\s\S]*?(?=\/\/==== ACTION)/, '');
  const out = encode(pou, v);
  parseXml(out);
  assert.ok(!out.includes('<Property'));
  assert.ok(!out.includes('FB_Motor.Speed.Get'));
  assert.ok(out.includes('<Action Name="Reset"'));
});

test('invalid views are rejected with a line number', () => {
  assert.throws(() => encode(pou, decode(pou) + '//==== GET Missing ====\nVAR\nEND_VAR\n'), /PROPERTY Missing/);
  assert.throws(() => encode(load('ST_Axis.TcDUT'), decode(load('ST_Axis.TcDUT')) + '//---- IMPLEMENTATION ----\nx;\n'), /no implementation/);
});

test('merge conflict in the XML structure is reported as ConflictError, not a parse error', () => {
  const xml = pou.replace(/( *<Method Name="Start"[^\r\n]*\r?\n)/,
    '<<<<<<< HEAD\r\n$1=======\r\n    <Method Name="Start" Id="{a1b2c3d4-0000-0000-0000-000000000099}" FolderPath="Other\\">\r\n>>>>>>> feature\r\n');
  assert.notEqual(xml, pou);
  assert.throws(() => decode(xml), (e: Error) => e instanceof ConflictError && /merge conflict/.test(e.message));
  assert.throws(() => encode(xml, decode(pou)), ConflictError);
});

test('merge conflict between XML elements (no parse error) is still a ConflictError', () => {
  const xml = pou.replace(/( *<Method Name="Start"[^\r\n]*\r?\n)/, '<<<<<<< HEAD\r\n=======\r\n>>>>>>> feature\r\n$1');
  assert.notEqual(xml, pou);
  assert.throws(() => decode(xml), ConflictError);
});

test('merge conflict inside <LineIds> keeps the ST view and is dropped on save', () => {
  const xml = pou.replace(/( *<LineId [^\r\n]*\r?\n)/, '<<<<<<< HEAD\r\n$1=======\r\n      <LineId Id="99" Count="1" />\r\n>>>>>>> feature\r\n');
  assert.notEqual(xml, pou);
  assert.equal(decode(xml), decode(pou));
  const out = encode(xml, decode(xml));
  assert.doesNotMatch(out, /^(<{7}|={7}|>{7})/m);
  assert.equal(decode(out), decode(pou));
});

test('merge conflict inside ST code stays editable in the view', () => {
  const xml = pou.replace(/( *_fSpeed := fSetSpeed;\r?\n)/, '<<<<<<< HEAD\r\n$1=======\r\n    _fSpeed := 2.0 * fSetSpeed;\r\n>>>>>>> feature\r\n');
  assert.notEqual(xml, pou);
  const v = decode(xml);
  assert.match(v, /^<{7} HEAD$/m);
  const resolved = encode(xml, v.replace(/<{7} HEAD\n([\s\S]*?)={7}\n[\s\S]*?>{7} feature\n/, '$1'));
  assert.equal(decode(resolved), decode(pou));
});

test('hasXmlConflict: only markers in the XML structure count, a BOM is ignored', () => {
  const xmlConflict = pou.replace(/( *<Method Name="Start"[^\r\n]*\r?\n)/, '<<<<<<< HEAD\r\n=======\r\n>>>>>>> feature\r\n$1');
  const codeConflict = pou.replace(/( *_fSpeed := fSetSpeed;\r?\n)/, '<<<<<<< HEAD\r\n$1=======\r\n    _fSpeed := 2.0;\r\n>>>>>>> feature\r\n');
  assert.equal(hasXmlConflict(xmlConflict), true);
  assert.equal(hasXmlConflict('﻿' + xmlConflict), true);
  assert.equal(hasXmlConflict(codeConflict), false);
  assert.equal(hasXmlConflict(pou), false);
  assert.equal(hasXmlConflict('<not an object/>'), false, 'other decode errors are no conflict');
});

test('sectionsOfXml lists the same keys decode writes headers for', () => {
  const xml = pou;
  const keys = sectionsOfXml(xml).map(s => s.key);
  const headers = decode(xml).split('\n').flatMap(l => { const m = /^\/\/==== (\w+) (\w+) ====$/.exec(l); return m ? [`${m[1]}:${m[2]}`] : []; });
  assert.equal(keys[0], 'MAIN');
  assert.deepEqual(keys.slice(1), headers);
});

// A parser that loops must not hang the test run: parse in a child process with a timeout.
function parseInChild(src: string) {
  const code = `try { require(${JSON.stringify(join(__dirname, '..', 'src', 'xml'))}).parseXml(${JSON.stringify(src)}); console.log('parsed'); } catch (e) { console.log('threw ' + e.message); }`;
  return spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 5000 });
}

test('an unterminated processing instruction throws instead of looping', () => {
  const r = parseInChild('<a><?pi never closed');
  assert.equal(r.error, undefined, 'timed out');
  assert.match(r.stdout, /threw Unterminated/);
});

test('an unterminated declaration (<!DOCTYPE) throws', () => {
  const r = parseInChild('<a><!DOCTYPE never closed');
  assert.equal(r.error, undefined, 'timed out');
  assert.match(r.stdout, /threw Unterminated/);
});

test('viewOffset maps a position in the XML (search hit) to the same code in the view', () => {
  for (const xml of [pou, pou.replace(/\r?\n/g, '\r\n')]) {
    const v = decode(xml);
    for (const code of ['_fSpeed := fSetSpeed;', 'Start := TRUE;', 'Speed := _fSpeed;', "'a]]", '>b\';', 'fSpeed : LREAL;']) {
      const at = xml.indexOf(code);
      const from = viewOffset(xml, at)!;
      const want = code === '>b\';' ? v.indexOf("a]]>b") + 3 : v.indexOf(code === "'a]]" ? "'a]]>b" : code);
      assert.equal(from, want, code);
      if (!code.includes(']]')) assert.equal(v.slice(from, viewOffset(xml, at + code.length)), code, code);
    }
    // outside the ST code: the section's first line
    const lines = v.split('\n');
    const lineOf = (o: number) => v.slice(0, o).split('\n').length - 1;
    assert.equal(lines[lineOf(viewOffset(xml, xml.indexOf('Name="Start"'))!)], '//==== METHOD Start ====');
    assert.equal(lines[lineOf(viewOffset(xml, xml.indexOf('Name="Get"'))!)], '//==== GET Speed ====');
    assert.equal(viewOffset(xml, xml.indexOf('<POU')), 0);
    assert.equal(viewOffset(xml, 0), undefined);
  }
});
