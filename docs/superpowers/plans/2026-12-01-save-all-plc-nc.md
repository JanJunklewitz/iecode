# Save All Independent: PLC projects and NC axes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The save-all button also moves PLC projects stored in the `.tsproj` (with their instance) and inline NC axes into their own `.xti`, exactly as TwinCAT XAE 4024 writes them.

**Architecture:** Two new extractors next to `extractBox`/`extractPlcInstance` in `extension/src/core/iolinkmasters.ts`, called from `planSaveAllIndependent` in `extension/src/core/independentFiles.ts`. A PLC project is first cut out of the `.tsproj` into a project file whose instance is still inline, then the existing instance extractor runs on that text in the same plan. The PLC instance folder rule is fixed in both the reader (`iotree.ts`) and the instance extractor.

**Tech Stack:** TypeScript, VS Code extension, `node:test` (`npm test` in `extension/`).

**Spec:** `docs/superpowers/specs/2026-12-01-save-all-plc-nc-design.md` (section "Reference" pins every format detail).

## Global Constraints

- Code, comments, messages, tests, docs, commits: English.
- Public repo: fixtures and docs use generic names only (`Plc`, `Plc2`, `Axis A`, `Device 3 …`); never names from the reference project.
- Commits: `git commit -s`, author/committer/Signed-off-by the GitHub noreply address already configured; every commit has a 1–3 sentence "why" body; no Co-Authored-By.
- Keep existing whitespace of untouched lines; BOM and line endings of a file are kept (`bom`/`eol` handling as in `extractBox`).
- Anything whose format is not pinned by the spec stays inline and goes into `plan.skipped` with a reason.

## Review Focus

1. Project named differently from its folder (`Plc2` in `_Config/PLC/`): instance must go to `_Config/Plc2/`, and the IO-Link tree must still find its links after saving. (Task 1 test.)
2. Stale `_Config/PLC/<Project>.xti` that nothing references: overwritten and listed in `plan.replaced`; a referenced one: plan throws. (Task 2 test.)
3. Running save-all twice: second plan has no created/changed files. (Tasks 2 and 3 tests.)
4. `.tsproj` data types still used by something else (an inline device) must survive the prune. (Task 2 test.)
5. Axis with `AxisType` other than 1: stays inline and is listed. (Task 3 test.)

---

### Task 1: PLC instance folder follows the project name

**Files:**
- Modify: `extension/src/core/iotree.ts:108-109`
- Modify: `extension/src/core/iolinkmasters.ts:239-275` (`extractPlcInstance`)
- Test: `extension/test/independentFiles.test.ts`

**Interfaces:**
- Produces: `export function plcInstanceDir(projectFile: string, projectName: string): string` in `iolinkmasters.ts` — returns `path.dirname(projectFile)` when its base name equals `projectName` case-insensitively, else `path.join(path.dirname(path.dirname(projectFile)), projectName)` (i.e. `_Config/<projectName>`). Name passes through `toFileName`.
- `extractPlcInstance(parentSrc, parentFile, prune?)` keeps its signature; its `file` now uses `plcInstanceDir(parentFile, <Project Name attr>)`.

- [ ] **Step 1: Write the failing test** `save all: the instance of a project named unlike its folder goes to _Config/<project>`

Fixture: copy of the existing PLC fixture with project `Plc2` in `_Config/PLC/Plc2.xti`, instance `Plc2 Instance`, one link. Assertions:
```ts
assert.ok(plan.created.some(c => c.file === join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti')));
await writeSaveAllPlan(plan);
assert.deepEqual(await links(), before);           // reader finds the instance in _Config/Plc2
assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
```

- [ ] **Step 2: Run** `cd extension && npm test` — Expected: the new test FAILS (file created under `_Config/PLC`), existing PLC test passes.

- [ ] **Step 3: Implement `plcInstanceDir`, use it in `extractPlcInstance` and in `iotree.ts` line 109** (reader: `dir = plcInstanceDir(full, project Name attr ?? name)`).

- [ ] **Step 4: Run** `npm test` — Expected: all PASS (old test still gets `_Config/PLC/Plc Instance.xti`).

- [ ] **Step 5: Commit** `Put a PLC instance into the folder named after its project` — body: TwinCAT stores `Plc2 Instance.xti` under `_Config/Plc2`, not next to `_Config/PLC/Plc2.xti`; the old rule only worked for a project called Plc.

### Task 2: PLC projects stored in the .tsproj

**Files:**
- Modify: `extension/src/core/iolinkmasters.ts` (new `extractPlcProject`)
- Modify: `extension/src/core/independentFiles.ts:125-148`
- Test: `extension/test/independentFiles.test.ts`

**Interfaces:**
- Consumes: `extractPlcInstance`, `plcInstanceDir` (Task 1), `pruneUnused`, `itemFile`, `movedBody`, `cutLines`.
- Produces: `export function extractPlcProject(tsprojSrc: string, tsprojFile: string, offset: number): Extraction` — `file` = `<tsproj dir>/_Config/PLC/<toFileName(Name)>.xti`; `content` = `TcSmItem` with `ClassName="CNestedPlcProjDef"` (root attributes copied from the `.tsproj` root as `itemFile` does for boxes), all `.tsproj` data types then `pruneUnused`, the `<Project …>` element moved to depth 1 with every attribute and child, and a `<Mappings>` holding the `.tsproj` owners `TIPC^<Name>^…` renamed to `…` (prefix `TIPC^<Name>^` removed); `parent` = `.tsproj` with the element replaced by `<Project File="<Name>.xti"/>`, those owners cut (whole `<Mappings>` if empty), then `pruneUnused`.

- [ ] **Step 1: Write the failing test** `save all: a PLC project stored in the .tsproj moves to _Config/PLC, its instance to _Config/<project>`

Fixture `.tsproj`: one inline device using data type `ST_Dev`, inline `<Plc><Project Name="Plc2" AmsPort="852">` with an inline `<Instance … TmcPath="..\Plc2.tmc">` using `ST_Io`, `.tsproj` `<Mappings>` with owners `TIPC^Plc2^Plc2 Instance` (linked to the device) and one IO-to-IO owner; a stale unreferenced `_Config/PLC/Plc2.xti`. Assertions:
```ts
assert.equal(readFileSync(join(dir, '_Config', 'PLC', 'Plc2.xti'), 'utf8'),
  `<?xml version="1.0"?>\n<TcSmItem … ClassName="CNestedPlcProjDef">\n\t<Project Name="Plc2" AmsPort="852">\n\t\t<Instance File="Plc2 Instance.xti"/>\n\t</Project>\n</TcSmItem>\n`);
assert.deepEqual(plan.replaced, [join(dir, '_Config', 'PLC', 'Plc2.xti')]);
const inst = readFileSync(join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti'), 'utf8');
assert.match(inst, /ClassName="CTComPlcObjDef">\n\t<DataTypes>[\s\S]*ST_Io/);
assert.match(inst, /\n\t\t<Name>__FILENAME__<\/Name>\n/);
assert.match(inst, /TmcPath="\.\.\\Plc2\.tmc"/);                 // unchanged
assert.match(inst, /\t<Mappings>\n\t\t<OwnerA>\n\t\t\t<OwnerB Name="TIID\^/);
const ts = readFileSync(tsproj, 'utf8');
assert.match(ts, /\t\t\t<Project File="Plc2\.xti"\/>\n/);
assert.ok(ts.includes('ST_Dev') && !ts.includes('ST_Io') && !ts.includes('TIPC^Plc2'));
assert.ok(ts.includes('<OwnerA Name="TIID^'));                  // IO-to-IO owner stays
assert.ok(!plan.skipped.some(s => s.includes('stored in the .tsproj')));
assert.deepEqual(await links(), before);
assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
```
Second test `save all: a referenced file in the way of a PLC project is refused`: `_Config/PLC/Plc2.xti` referenced by another `<Project File="Plc2.xti"/>` → `await assert.rejects(planSaveAllIndependent(...), /already referenced/)`.

- [ ] **Step 2: Run** `npm test` — Expected: both new tests FAIL.

- [ ] **Step 3: Implement `extractPlcProject`, then in `planSaveAllIndependent` replace the "stored in the .tsproj" skip with:** for each inline `<Project>` under `<Plc>` (from the end of the `.tsproj`, like boxes): `extractPlcProject` → `extractPlcInstance` on its `content` → push project file (final text = instance step's `parent`) and instance file into `created` (same collision/`tooLong`/`replaced` checks as boxes); the `.tsproj` text goes into `texts`/`changedKeys`. A `<Project>` without `<Instance>` keeps the moved-project file with nothing further.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `Save PLC projects stored in the .tsproj as independent files` — body: the save-all button listed them as skipped and left the job to TwinCAT; the layout follows a by-hand XAE save.

### Task 3: NC axes

**Files:**
- Modify: `extension/src/core/iolinkmasters.ts` (new `extractNcAxis`)
- Modify: `extension/src/core/independentFiles.ts`
- Modify: `docs/superpowers/specs/2026-12-01-save-all-plc-nc-design.md` (NC task inline in `.tsproj`: listed, not moved — no reference format)
- Test: `extension/test/independentFiles.test.ts`

**Interfaces:**
- Produces: `export function extractNcAxis(ncSrc: string, ncFile: string, offset: number, prune = true): Extraction` — `file` = `<dir of ncFile>/Axes/<toFileName(name)>.xti`; `content` root `ClassName="CNcAxisDef" SubType="1"`, used data types, `<Axis …>` with all attributes and `<Name>__FILENAME__</Name>`, owners `Axes^<name>` → nameless `<OwnerA>`, `Axes^<name>^rest` → `Name="rest"`; `parent` = axis replaced by `<Axis File="<name>.xti" Id="<Id>"/>`, owners cut (whole `<Mappings>` if empty), pruned when `prune`.
- `unsupportedItem` is not reused; the plan skips `AxisType !== "1"` with reason `AxisType <n> is not supported`.

- [ ] **Step 1: Write the failing test** `save all: NC axes move into _Config/NC/Axes with their data types and links`

Fixture: `.tsproj` `<NC File="NC.xti"/>`; `NC.xti` (`CNcSafTaskDef`) with data type `ST_Enc`, task, `Axis A` (Id 2, `AxisType="1"`), `Axis B` (Id 9, `AxisType="1" GroupId="1"`), `Axis C` (`AxisType="3"`), `<Mappings>` with owners `Axes^Axis A`, `Axes^Axis B` linked to a device. Assertions:
```ts
assert.match(nc, /\t\t<Axis File="Axis A\.xti" Id="2"\/>\n\t\t<Axis File="Axis B\.xti" Id="9"\/>\n/);
assert.ok(nc.includes('ST_Enc'));                                // still used by the inline Axis C
assert.ok(nc.includes('<Name>Axis C</Name>') && !nc.includes('Axes^Axis A'));
assert.match(plan.skipped.join('\n'), /Axis C in .*NC\.xti: AxisType 3 is not supported/);
const b = readFileSync(join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti'), 'utf8');
assert.match(b, /ClassName="CNcAxisDef" SubType="1">/);
assert.match(b, /\n\t<Axis Id="9" CreateSymbols="true" AxisType="1" GroupId="1">\n\t\t<Name>__FILENAME__<\/Name>/);
assert.match(b, /\t<Mappings>\n\t\t<OwnerA>\n\t\t\t<OwnerB Name="TIID\^/);
assert.deepEqual(await links(), before);
assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
```
Plus: an NC task inline in the `.tsproj` lands in `plan.skipped` with `NC task …: stored in the .tsproj (save it as independent file in TwinCAT first)`.

- [ ] **Step 2: Run** `npm test` — Expected: new test FAILS.

- [ ] **Step 3: Implement `extractNcAxis` and the NC step in `planSaveAllIndependent`** (NC files from `linkFileSet` with `category === 'NC'`; axes handled from the end of the file with `prune=false`, one `pruneUnused` per file, same checks as boxes). Update the spec line about the inline NC task.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `Save NC axes as independent files` — body: NC axes were the last item type the button left inline; layout from a by-hand XAE save.

### Task 4: Wording, docs, and check against the TwinCAT reference

**Files:**
- Modify: `extension/src/views/independentFiles.ts` (messages: `box(es)` → `item(s)`, "every box" → "every item")
- Modify: `extension/package.json` (titles: `iecode.saveAllIndependentEverywhere` → "Save Everything as Independent Project Files", `iecode.saveAllIndependent` → "Save All Items as Independent Project Files"; IDs and menus unchanged)
- Modify: `extension/README.md:63,161`, `extension/CHANGELOG.md` (Unreleased: PLC projects in the `.tsproj`, NC axes, instance folder fix)
- Modify: `extension/src/core/independentFiles.ts:1-9` header comment

- [ ] **Step 1: Apply the wording/doc changes; run** `npm test` — Expected: all PASS.

- [ ] **Step 2: Reference check (not committed, user's project stays untouched).** In the scratchpad: `git -C <system repo> worktree add <scratch>/ref HEAD`, run a small node script that calls `planSaveAllIndependent` + `writeSaveAllPlan` from `extension/out/src/core/independentFiles.js` on the `.tsproj` in `<scratch>/ref`, then compare against the user's working tree (TwinCAT result) for the `.tsproj`, `_Config/NC/NC.xti`, `_Config/NC/Axes/*.xti`, `_Config/PLC/*.xti` and every `_Config/<project>/*Instance.xti`. Expected: identical, or differences only in line endings/BOM; any other difference is a bug to fix before committing. Remove the worktree afterwards.

- [ ] **Step 3: Commit** `Name the save-all commands after what they now cover` — body: the button now covers PLC projects and NC axes, "boxes" no longer describes it.
