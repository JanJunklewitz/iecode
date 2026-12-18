// .iecode.json: formatter and lint settings the VS Code extension and the iecode CLI share. The nearest one above a file applies.
// Ported to C# in cli/src/IECode.Core/St/IECodeConfig.cs: keep both in step. The JSON schema is schemas/iecode.schema.json.

import { readFileSync } from 'fs';
import * as path from 'path';
import { FORMAT_DEFAULTS, FormatOptions } from '../lang/format';
import { Level } from './findings';

export const CONFIG_NAME = '.iecode.json';

export interface IECodeConfig {
  /** The file it was read from; undefined: the defaults. */
  file?: string;
  format: FormatOptions;
  lint: { rules: Record<string, Level | 'off'>; namingPrefixes: Record<string, string> };
  /** Unknown keys and the like: ignored, but worth telling. */
  warnings: string[];
}

/** The config file is no valid JSON or has a value of the wrong type. */
export class ConfigError extends Error {
  constructor(public file: string, detail: string) { super(`${file}: ${detail}`); }
}

const LEVELS = ['error', 'warning', 'info', 'hint', 'off'];
export const defaultConfig = (): IECodeConfig => ({ format: { ...FORMAT_DEFAULTS }, lint: { rules: {}, namingPrefixes: {} }, warnings: [] });

export function parseConfig(text: string, file: string): IECodeConfig {
  const out: IECodeConfig = { ...defaultConfig(), file };
  let json: unknown;
  try { json = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw new ConfigError(file, `not valid JSON (${(e as Error).message})`); }
  const object = (v: unknown, name: string): Record<string, unknown> => {
    if (v === undefined) return {};
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ConfigError(file, `${name} must be an object`);
    return v as Record<string, unknown>;
  };
  const unknown = (o: Record<string, unknown>, known: string[], prefix: string) => {
    for (const k of Object.keys(o)) if (!known.includes(k)) out.warnings.push(`${file}: unknown key "${prefix}${k}"`);
  };
  const root = object(json, 'the file');
  unknown(root, ['$schema', 'format', 'lint'], '');

  const f = object(root.format, 'format');
  unknown(f, ['indent', 'alignDeclarations', 'uppercaseKeywords'], 'format.');
  if (f.indent !== undefined) {
    if (f.indent !== 'auto' && f.indent !== 'tab' && !(Number.isInteger(f.indent) && (f.indent as number) >= 1 && (f.indent as number) <= 16))
      throw new ConfigError(file, 'format.indent must be "auto", "tab" or a number of spaces from 1 to 16');
    out.format.indent = f.indent as FormatOptions['indent'];
  }
  for (const k of ['alignDeclarations', 'uppercaseKeywords'] as const) {
    if (f[k] === undefined) continue;
    if (typeof f[k] !== 'boolean') throw new ConfigError(file, `format.${k} must be true or false`);
    out.format[k] = f[k] as boolean;
  }

  const l = object(root.lint, 'lint');
  unknown(l, ['rules', 'namingPrefixes'], 'lint.');
  for (const [k, v] of Object.entries(object(l.rules, 'lint.rules'))) {
    if (typeof v !== 'string' || !LEVELS.includes(v)) throw new ConfigError(file, `lint.rules.${k} must be one of ${LEVELS.join(', ')}`);
    out.lint.rules[k] = v as Level | 'off';
  }
  for (const [k, v] of Object.entries(object(l.namingPrefixes, 'lint.namingPrefixes'))) {
    if (typeof v !== 'string') throw new ConfigError(file, `lint.namingPrefixes.${k} must be a text`);
    out.lint.namingPrefixes[k] = v;
  }
  return out;
}

/** The config for a file: the nearest .iecode.json in its folder or above, else the defaults. Throws ConfigError. */
export function configFor(file: string): IECodeConfig {
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    const p = path.join(dir, CONFIG_NAME);
    let text: string | undefined;
    try { text = readFileSync(p, 'utf8'); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw new ConfigError(p, (e as Error).message);
    }
    if (text !== undefined) return parseConfig(text, p);
    if (path.dirname(dir) === dir) return defaultConfig();
  }
}
