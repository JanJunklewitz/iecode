# `io links`: split columns, project column, safer `--csv` Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `iecode io links` gives callers the parts of a link they need without guessing at `^` paths: project, device, box, channel, entry with its stable PDO index, direction, PLC task and symbol, size and offsets. The same fields come in the CSV and in the `--json` result. `--csv` no longer swallows the next option as its file name.

**Architecture:** `IoTree.Read` already knows every box of the IO tree (`BoxCatalog`). It now also indexes the PDO entries of each box (`Box/…/Pdo/Entry`: index, subindex, data type, `InOut`) and returns them in `IoSnapshot.Entries`. `IoLinks.Load` splits every link into the new fields with this catalogue and stores them as init properties of `IoLink`, so the JSON result needs no extra code. The CSV keeps its first four columns (`Variable;IO;Attributes;File`) and appends the new ones, so existing readers that use columns 0 and 1 keep working.

**Tech Stack:** C# .NET 10, System.CommandLine, xUnit.

## Input: user feedback (2026-12-08)

| # | Report | Finding | Decision |
|---|--------|---------|----------|
| 1 | `--csv --full` wrote a file named `--full` | System.CommandLine takes the next token as the option value | Reject a value that starts with `-` (usage error). `--csv -` writes the CSV to stdout and prints no table (not with `--json`). Same for `io diff --csv`. |
| 2 | Every link listed twice | Not reproducible on one project (no duplicates). A folder that holds two system projects with the same links (e.g. a real and a simulation project) gives identical lines, because the CSV has no project column; the sort puts them next to each other. | New column `Project`: the `.tsproj` path relative to the given folder (both projects are often named the same, e.g. `M/M.tsproj`). The CSV is sorted by project first. Links of different projects stay separate on purpose. |
| 3 | Channel entry name not stable | TwinCAT may store the linked variable's name as the entry name; the ESI default name (`Input`/`Output`) is not stored in the project. | New columns `EntryIndex` (`0x7080:01`, from the PDO entry) and `DataType` (`BIT`), which are stable. `Entry` stays the stored name. |
| 4 | One `^` path, callers guess where the box ends | `IoTree` already has the box catalogue | New columns `Device`, `BoxPath`, `Box`, `BoxType`, `Channel`, `Entry`, `Direction`, `PlcProject`, `PlcTask`, `PlcSymbol`. |
| 5 | Attributes empty, order varies | `Variable` is already the PLC / NC side for every link with one IO side; `Attributes` is empty for links without `Size`/`Offs`. `RestoreInfo` exists only on archived links (`<UnrestoredVarLinks>`), which are not listed. | New columns `Size`, `OffsVariable`, `OffsIo` (offsets follow the swapped sides, unlike `OffsA`/`OffsB`). Document that only active links are listed. |
| 6 | JSON output | The global `--json` already returns `links` | The new fields come in the JSON automatically through `IoLink`. Document it. |

## Global Constraints

- Public repository: generic names in code, tests and docs.
- Commits: English subject plus a 1-3 sentence why-body, noreply address, `git commit -s`.
- C# build and test only through the PowerShell tool, as separate commands.
- The VS Code extension has its own CSV (`extension/src/core/iolinks.ts`); it is not changed in this plan.

## Field rules

- **Hardware side** (`Io`, starts with `TIID^`): `Device` = first segment after `TIID^`. The deepest box of the catalogue that prefixes the path is the box: `Box` = its last segment, `BoxPath` = the box segments between device and box (joined with `^`, without device and box), `BoxType` = the text in the last parentheses of the box name (`Term 2 (EL1008)` → `EL1008`). The rest after the box (or after the device when there is no box) is `Channel` (first segment) and `Entry` (the rest); a single remaining segment is `Entry` with an empty `Channel`.
- **Entry catalogue**: per box, every `Pdo` whose nearest `Box` ancestor is this box; key `<box path>^<Pdo Name>^<Entry Name>`; value `EntryIndex` (`0x{Index}:{Sub:2}` from `#x…`, empty for index 0), `DataType` (`Type` element), direction (`InOut="1"` = output, else input). A slotted box (one module per axis, IO-Link ports) repeats PDO names; a PDO a module points to (`PdoIndex`, decimal) is also keyed `<box>^<module>^<pdo>^<entry>`, the path TwinCAT links. When one key still has several entries, only the fields they agree on stay; a key with differing directions is dropped. Sub-entries stored flat (`Status__Underrange`) are also keyed nested (`Status^Underrange`). Devices written into the `.tsproj` (no independent files) count for the split, but not as YAML levels (parity with the extension).
- **Review round (2026-12-08):** findings of the code review and a Copilot second opinion were applied (sub-entries, module paths, inline devices, renamed PLC instances, NC without task, PLC task direction wins, IO-to-IO without direction, range checks for index / subindex, `\r` quoted in CSV, empty `--csv` refused). Not done: `io diff` has no project column yet (existing), and a missing box file still shifts the split (known limit).
- **Direction** (`input` / `output`, from the PLC's view): from the entry catalogue; else from a path segment `Inputs`/`Outputs` on the IO side; else from the PLC task segment (`… Inputs` / `… Outputs`); else empty.
- **PLC side** (`Variable`): `TIPC^<p>^<p> Instance^<task> Inputs|Outputs^<symbol>` → `PlcProject`, `PlcTask`, `PlcSymbol`. `TINC^<task>^<rest>` → `PlcProject` = `NC`, `PlcTask` = task (empty for the `__FILENAME__` placeholder), `PlcSymbol` = rest; the last direction fallback is an `Inputs`/`Outputs` segment of the NC side. Otherwise empty. For IO-to-IO links both PLC fields stay empty and the split uses `Io`.

## Tasks

### Task 1: Entry catalogue in `IoTree`

- [x] Test (`IoLinkTests`): a device `.xti` with a box holding `Pdo Name="Channel 1" InOut="1"` / `Entry Name="Output" Index="#x7000" Sub="#x01"` / `Type BIT` gives `snapshot.Entries["TIID^Device 1^Term 3 (EL2008)^Channel 1^Output"]` = (`0x7000:01`, `BIT`, output).
- [x] `IoSnapshot` gets `Entries` (optional, default empty); `Read` fills it with a `BoxElements` pass shared with `BoxCatalog`.

### Task 2: Split fields on `IoLink`

- [x] Tests: split of a two-level box path, a device without box (`Inputs^Var`), PLC and NC side, direction fallbacks, `Size` / offset swap, `Project`.
- [x] `IoLink` gets init properties; `IoLinks.Load` and `IoLinks.Split(link, snapshot, project)` fill them.

### Task 3: CSV columns

- [x] Test: header `Variable;IO;Attributes;File;Project;Device;BoxPath;Box;BoxType;Channel;Entry;EntryIndex;DataType;Direction;PlcProject;PlcTask;PlcSymbol;Size;OffsVariable;OffsIo`, one line per link.
- [x] `ToCsv` writes them.

### Task 4: `--csv` option checks and stdout

- [x] Shared `CsvOption` helper in `IoCommands`: value starting with `-` (other than `-`) → usage error `--csv needs a file name, got '--full'`; `-` → CSV to stdout, no table lines; with `--json` → usage error.
- [x] Manual check: `io links <folder> --csv --full` exits with the usage code and writes no file.

### Task 5: Docs

- [x] `cli/README.md`: `io links` row names the columns, `--csv -`, `--json` and "active links only".
