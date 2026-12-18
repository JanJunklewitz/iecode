# iecode CLI

TwinCAT 3 engineering from the command line: build, check, activate, save and update libraries,
protect projects, talk to targets over ADS. Made for developer machines and CI.

- **Windows + TwinCAT XAE (4024 / 4026)** for everything that drives the XAE shell or ADS.
- **Any OS** for the file-based commands: `info`, `io links | diff`, `ads symbols | diff`, `lib list | info | update | outdated | installed | restore --dry-run`,
  `ws list | graph | build --dry-run | release --no-save`, `clean --artifacts`, `format`, `lint`.
- Every command supports `--json` (one JSON document on stdout) and returns [stable exit codes](#exit-codes).

## Commands

| Command | What it does | Needs |
|---|---|---|
| `info [sln] [--installed]` | TwinCAT and PLC projects, saved TwinCAT version, library metadata; `--installed` lists installed TwinCAT versions | files (`--installed`: XAE) |
| `build [sln] [-p <platform>]… [--clean] [-c <config>] [--no-save] [--isolate [--keep-isolated] [--isolate-dir <dir>] [--copy-tmc]]` | Build one or more target platforms; compiler messages with file and line. Prints how many files changed in `git status` (`-v` lists them, JSON `changedFiles`). `--no-save` skips the save before the build and closes the solution without saving (XAE may still save a project it changes while building). `--isolate` builds in a temporary copy of the repository (ignored files included; `.git`, `.vs`, `_CompileInfo`, `_Boot` left out), so the working tree stays as it is; diagnostics point at the original files. It stops when the solution references files outside the repository, by absolute path or with unresolved `$(...)` variables, or contains projects other than `.plcproj`, `.tsproj`, `.tspproj` (a copy is no sandbox: other project types could still write to the original through absolute output paths or build hooks). `--copy-tmc` copies the `.tmc` files the build changed back after a successful build (never over a file that changed in the repository meanwhile), `--keep-isolated` keeps the copy | XAE |
| `check [sln]` | "Check all objects" on every PLC project | XAE |
| `clean [sln]` | Clean the solution in XAE | XAE |
| `clean [folder] --artifacts [--boot] [--dry-run]` | Delete generated `_CompileInfo` (and `_Boot`) folders | files |
| `activate [sln] [-t <netid>]… [--no-restart] [--no-build] [--project <name>]` | Build, activate the configuration on one or more targets (default: local), restart in run mode. Confirms the "potential symbol type change" dialog | XAE |
| `encrypt [sln] --protect "<tree path>,encrypted=true,signed=true,level=<name>"…` | Object protection with TwinCAT 3 Security Management (encryption, signing, protection level) | XAE |
| `encrypt [sln] --compiled-library [--plc <name>] [--out <dir>]` | Ship a library without source | XAE |
| `user status` | Active TwinCAT user (after `--userdb` / `--user` / `--credential`) | XAE |
| `lib save [sln] [--compiled] [--install] [--plc <name>] [-o <dir>]` | Save a PLC project as `<Title>_<Version>.library` / `.compiled-library`. Default output: `dist` next to the solution. `--install` installs the saved file with RepTool, with the TwinCAT build the shell used | XAE |
| `lib save-all [folder] [--compiled] [--install] [--libraries-only] [-o <dir>\|--dist <name>] [--fail-fast] [--dry-run]` | Save every PLC project of a workspace as `.library` / `.compiled-library` with one XAE shell, in build order (with `--install` libraries are installed before their users). Default output: `dist` next to each solution. Continues after a failure and exits with an error at the end unless `--fail-fast`. A repository timeout (exit 17) stops the batch even without `--fail-fast`; JSON `data` still lists `results`, `notStarted` and `stopped` so a caller can resume | XAE (`--dry-run`: files) |
| `lib list [paths…] [--csv <file>] [--repository <dir>]` | Library references and the version that applies (pinned or `*`); for `*` also the highest installed version in the library repository (JSON `resolvedVersion`) | files |
| `lib info [paths…]` | Title, company and version of library projects | files |
| `lib update [paths…] --lib <name>[=<ver>]… [--to <ver>\|--to latest\|--from-project <plcproj>] [--vendor] [--dry-run]` | Set library versions in every `.plcproj` below the paths. `--lib` is repeatable; `name=version` pairs cannot be combined with `--to`. `--vendor` without `--lib` updates every library of that vendor, each to its newest installed version (`--to latest`) or to `*` (`--to *`). Checks every version and file before the first write. Edits text in place: formatting, BOM and CRLF stay. JSON keeps `library` / `version` (first item) and adds `items` | files |
| `lib outdated [paths…] [--repository <dir>]` | Pinned references with a newer version in the library repository | files |
| `lib installed [--lib <pattern>] [--vendor <vendor>] [--repository <dir>]` | Libraries in the local library repository; `--lib` takes `*` and `?` as wildcards (e.g. `Tc3_*`) | files |
| `lib check [paths…] [--repository <dir>]…` | Find library references that cannot resolve, before a build: pinned versions that are not installed and `*` references with no version installed. Looks in every library repository of the PC (4024 and 4026 can differ) unless `--repository` is given. Exit 3 when something is missing; JSON `data.problems` | files |
| `lib restore [paths…] -s <folder>… [--dry-run]` | Install the library versions pinned in the `.plcproj` files that are missing locally (CI, fresh PCs) | TwinCAT (`--dry-run`: files) |
| `lib install <file\|folder> [--overwrite] [--profile]` | Install libraries (RepTool). `--overwrite` applies to folders; a single file always replaces an installed version | TwinCAT |
| `lib install-project [paths…] [--missing-only] [--dry-run]` | Install the libraries kept in each project's `_Libraries` folder, like XAE's *Install Project Libraries*; `--missing-only` = *(Unknown versions)* | TwinCAT (`--dry-run`: files) |
| `lib uninstall <name>… --vendor <vendor> [--version all]` | Remove libraries (RepTool) | TwinCAT |
| `lib uninstall --all --vendor <vendor> --version <ver> [--repository <dir>]` | Remove every library of a vendor installed at one version; the names come from the library repository RepTool's profile changes (4026: ProgramData, 4024: below the TwinCAT folder; printed and shown in the confirmation). `--repository` only applies with `--all` and is rejected when it is not that repository; choose the repository with `--tc` or `--profile`. RepTool gets the version as installed (`1.3.1` matches `1.3.1.0`). Exit 3 when nothing matches | TwinCAT |
| `ws list [folder]` | Libraries, applications and standalone PLC projects in a workspace folder | files |
| `ws graph [folder] [--format text\|mermaid]` | Library dependencies (workspace link or pinned) and build order | files |
| `ws build [folder] [--affected [--since <ref>\|--changed <file\|id>…]] [--dry-run] [--no-save]` | Build in dependency order with one XAE shell per TwinCAT line; workspace libraries are saved + installed before their users. `--no-save` as in `build` | XAE (`--dry-run`: files) |
| `ws release <library> [--bump major\|minor\|patch\|<ver>] [--update-dependents] [--include-pinned] [--no-save]` | Bump the library version, save + install it, set the new version in the projects that use it | XAE (`--no-save`: files) |
| `io links [tsproj\|sln\|folder] [--at <ref>] [--csv <file>\|-] [--full] [--yaml]` | Active IO links (variable ↔ channel) of TwinCAT projects, from the `.tsproj` and the `.xti` files it references; working copy or any git commit. Archived links (`<UnrestoredVarLinks>`) are not listed. `--yaml` shows them as a hardware tree (device › box › terminal › channel) as YAML. The CSV (UTF-8 with BOM; `-` = only the CSV on stdout, without BOM) and the `--json` result split each link: `Project` (path relative to the given folder), `Device`, `BoxPath`, `Box`, `BoxType`, `Channel`, `Entry`, `EntryIndex` and `DataType` (from the PDO entry; stable when TwinCAT renames the entry), `Direction` (PLC view), `PlcProject`, `PlcTask`, `PlcSymbol`, `Size`, `OffsVariable`, `OffsIo`; the first four CSV columns stay `Variable;IO;Attributes;File` | files + git |
| `io diff [path] --from <ref> [--to <ref>] [--csv <file>\|-] [--fail-on-change]` | Compare IO links between two versions: added, removed, moved (other channel), changed (size / offsets). `--fail-on-change` exits with 18 for CI checks | files + git |
| `format [paths…] [--check] [--diff]` | Format the Structured Text in object files in place (see [Format and lint](#format-and-lint)). `--check` writes nothing and exits with 21 when a file is not formatted; `--diff` writes nothing and shows the changed lines. A section that cannot be formatted is reported and left as it is, the rest is formatted, and the exit code is 1 | files |
| `lint [paths…] [--rule <id>=<level>]… [--fail-on error\|warning\|info\|never]` | Check object files: XML structure and Structured Text rules. Exits with 22 when there is a finding of the `--fail-on` level (default `error`) or worse. `-v` also lists infos and hints | files |
| `target state\|run\|config [-t <netid>]` | TwinCAT runtime state, restart in run mode, switch to config mode | ADS |
| `ads read <symbol> [-t] [--port 851]` / `ads write <symbol> <value>` | Read / write PLC variables | ADS |
| `ads serve [-t <netid>] [--port 851]` | Live values for tools: JSON requests on stdin, JSON events and replies on stdout, until stdin closes (see [Live values](#live-values)) | ADS |
| `ads symbols [tmc\|plcproj\|sln\|folder] [--plc <name>] [--members] [--filter <text>] [--csv <file>] [--save <snapshot.json>] [--online --target <netid> --filter <text>]` | ADS interface of a PLC project (the symbols an HMI or other ADS client can access by name) from the build output `<PLC>.tmc`. No running PLC needed; warns if the sources are newer than the build | files (after `build`) |
| `ads diff [path] --against <snapshot.json\|.tmc> [--members] [--csv <file>] [--fail-on-change]` | Compare the ADS interface of the current build with a snapshot: added, removed, changed (type / size). `--fail-on-change` exits with 19 for CI checks | files (after `build`) |
| `mcp` | MCP stdio server for Claude Code: relays the ADS tools to the VS Code window that serves the working directory, until stdin closes (see [MCP bridge](#mcp-bridge-for-claude-code)) | VS Code with IECode |
| `shells list` / `shells kill [--force]` | The XAE shells iecode started that still run (PID, solution, whether their iecode still runs) / end the ones a killed run left behind. Only recorded processes with the same PID and start time are touched; a shell whose iecode still runs is ended only with `--force`. `kill` asks first (`--yes` in scripts) | Windows |
| `doctor` | Check TwinCAT, shells, RepTool and library repository on this machine | – |

### Global options

| Option | |
|---|---|
| `--tc 4024 \| 4026 \| 4024.66 \| 3.1.4024.66 \| auto` | TwinCAT version. `auto` uses the build the project was saved with, else the newest installed build of that line, and never moves a project to another line: a command that saves (`build` also with `--no-save`, because XAE may write a project while building; `activate`, `encrypt`, `lib save`, `lib save-all`, `ws build`, `ws release`) stops with exit 15 when that line is not installed, with exit 2 when the projects were saved with different lines, and with exit 2 when they carry no version while 4024 and 4026 are both installed; `check` and `clean` warn, go on and close the solution without saving. Installed builds come from the `Components\Plc\Build_*` folders. Selected through the TwinCAT Remote Manager |
| `--prog-id` | DTE ProgID, e.g. `TcXaeShell.DTE.17.0`; default is picked from `--tc` |
| `--userdb <file.tcudb>` | Select a user database before opening the project |
| `--user <name>` | Log in to TwinCAT user management; password from `IECODE_PASSWORD` or a prompt |
| `--credential <target>` | Log in with a generic credential from the Windows Credential Manager (asked and saved on first use) |
| `--visible`, `--show-ui` | Show the XAE window / allow its message boxes (both off by default). Without them, an unknown modal dialog of the hidden shell is cancelled after 10 s and the command fails with its title and text (exit 1); with them it is left for you to answer |
| `--timeout <s>` | Abort build or activation after N seconds (default 1800). Also limits how long a library install waits for another one and how long one RepTool run may take (it is stopped after that). 1 to 2147483 |
| `--max-errors <n>` | Print at most N errors (and N warnings) per build; `0` = all. Default 50 on a console, all when stderr is redirected to a file. Root causes are always printed, JSON always has every diagnostic |
| `--json`, `-v/--verbose`, `--no-color`, `-y/--yes`, `--pause` | Output and interaction |

Commands that change a remote target, delete files or protect a project ask first. In scripts and CI pass `--yes`;
without it, a non-interactive run stops with exit code 130 instead of assuming yes.

## Examples

```bash
iecode build MachineX.sln -p "TwinCAT RT (x64)" --tc 4024.66
iecode activate MachineX.sln -t 5.80.201.232.1.1 --yes
iecode lib save Tc3_MotorLib.sln --compiled --install -o dist
iecode lib update ../apps --lib Tc3_MotorLib --to latest --dry-run
iecode encrypt MachineX.sln --userdb Security/MachineX.tcudb --credential machinex-oem \
  --protect "TIPC^PLC1^PLC1 Project^POUs,encrypted=true,signed=true,level=Service" --yes
iecode ads write MAIN.bStart true -t local

# ADS interface contract for HMI / ADS clients: snapshot once, check every CI build against it
iecode build MachineX.sln
iecode ads symbols MachineX.sln --plc PLC1 --members --save PLC1.ads-interface.json
iecode ads diff MachineX.sln --plc PLC1 --against PLC1.ads-interface.json --fail-on-change
```

### Format and lint

`paths` are object files (`.TcPOU`, `.TcDUT`, `.TcGVL`, `.TcIO`), folders, `.plcproj` or `.sln`; the default is the current folder.
Neither command needs TwinCAT, so both run on a Linux CI runner:

```bash
iecode format                          # format everything below the current folder
iecode format --check                  # CI: exit code 21 when something is not formatted
iecode lint --fail-on warning          # CI: exit code 22 on errors and warnings
iecode lint --rule case-without-else=off --rule real-equality=error
```

The formatter changes whitespace, blank lines and keyword case, nothing else; it never wraps or joins lines. Files that are
already formatted stay byte-identical. The VS Code extension gives the same result. The `LineIds` of a changed
implementation are removed from the XML, as on every edit in the extension's ST view.

Settings come from the nearest `.iecode.json` in the folder of the file or above it, for the CLI and the editor alike:

```json
{
  "format": { "indent": "auto", "alignDeclarations": true, "uppercaseKeywords": true },
  "lint": { "rules": { "case-without-else": "off" }, "namingPrefixes": { "FUNCTION_BLOCK": "FB_" } }
}
```

`--rule` wins over the file. The [extension README](../extension/README.md#formatter-and-linter) lists the Structured Text rules, the `indent`
values and the comments that switch off formatting or a finding. The structure rules are `xml-parse`, `merge-conflict`, `guid-format`, `guid-unique`, `name-mismatch`,
`file-name-mismatch`, `member-structure`, `lineids-orphan` and `naming-prefix`. The object-oriented rules (signatures, FINAL, ABSTRACT)
need all files of a workspace and exist only in the extension.

### ADS interface without a running PLC

Every build writes the TwinCAT Module Class file `<PLC>.tmc` next to the `.plcproj`. It holds the same symbol
table the runtime serves over ADS: names, types, sizes, comments, data areas, and the data types used to expand
structs and function blocks (`--members`). `iecode ads symbols` reads it, so the interface is available right after
`iecode build` on any machine, with no activation and no target. `.tmc` files are usually git-ignored; commit a
snapshot (`--save`) instead and compare builds against it with `ads diff`.

Without any build, the VS Code extension shows the interface straight from the source code (GVL and program
variables, expanded with the project's own function blocks and structs) and compares it between commits; on the
command line that is `iecode-st ads <x.plcproj>` / `iecode-st ads-diff --rev <ref> <x.plcproj>`.

### Live values

`iecode ads serve` is the host process behind the VS Code ADS watchlist and scope. It holds one ADS connection,
polls the watched symbols with one sum read per cycle (by instance path, so a download never mixes up variables) and
talks JSON lines: requests on stdin (←), events and replies on stdout (→). Log lines go to stderr; the process ends with exit
code 0 when stdin closes, after it has answered every request read before that.

```text
→ {"event":"hello","protocol":2}                       first line, before anything about the target can fail
→ {"event":"state","connected":true}                   or connected:false with "error"; retried every 2 s
← {"id":1,"op":"watch","symbols":["MAIN.nCount","GVL.bRun"]}
→ {"id":1,"ok":true,"data":{"gen":1,"items":[{"symbol":"MAIN.nCount","type":"INT","numeric":true,"error":null}, …]}}
→ {"event":"samples","gen":1,"rows":[{"t":1730539200000,"v":["42","TRUE"]}]}
→ {"event":"reloaded","reason":"symbol version changed"}   the host resolved the symbols again by itself (download, online change, PLC restart); also when the items did not change
← {"id":2,"op":"read","symbols":["MAIN.sName"]}       one-off read, also of symbols not watched
← {"id":3,"op":"write","symbol":"MAIN.nCount","value":"7"}   replies with the value read back
← {"id":4,"op":"interval","ms":50}                    poll interval, 10 … 5000 ms (default 100)
← {"id":5,"op":"writeMany","writes":[{"symbol":"MAIN.a","value":"1"},{"symbol":"MAIN.b","value":"2"}]}   protocol 2: one sum write
← {"id":6,"op":"state","task":1}                     protocol 2: PLC run state, system state, cycle time and cycle counter of a task (1..16, default 1), online change count
```

Values are canonical text (`TRUE`/`FALSE`, decimal integers, REAL with `.`, enum member names, TIME as
`00:00:01.5000000`, DT as `2026-11-02T08:15:00`); `e` carries the raw number of enum items;
writes take enum member names in any case (the exact spelling wins). Only single values can be
watched; structs, function blocks, arrays, pointers and references get an item error, add their members instead.
After a download the symbols are resolved again; changed types start a new `gen` with an `items` event. At most 200 symbols per watch.
A symbol that is in the symbol table but not readable on the target gets an item error and is retried every 5 s; the others keep streaming.

A `write` reply tells how far the write got:
`ok:true` with `data.value` is written and read back; `ok:true` with `data.value:null` and `data.readBackError` is written, but the
read-back failed; `ok:false` with `"written":"no"` was not sent (unknown symbol, not a single value, value text does not parse);
`ok:false` without a `written` field failed in the ADS call itself, so the value may or may not have reached the PLC (a client
must treat a missing `written` as "outcome unknown", also when talking to an older CLI).

A `writeMany` request (protocol 2, 1 to 20 writes, each symbol once) prepares every value first and then sends them in one ADS sum
write, without a fallback to single writes, and reads the written items back with one sum read. The reply is
`{"ok":true,"data":{"items":[…]}}` with one entry per write in request order: `{"symbol","status","value"}` where `status` is
`written` (`value` is the read-back, or `readBackError` when only the read-back failed), `notWritten` (a device rejection proven
to have no effect, with `error` and `adsCode`) or `unknown` (every other non-zero code, with `error`; the value may or may not
have been written). `ok:false` with `"written":"no"` means nothing was sent (invalid request, unknown or non-single-value symbol, a
value that does not parse, a repeated symbol, more than 20 writes; the error names `writes[i]`); `ok:false` without `written` failed
after sending, so the outcome is unknown for every item. One request does not guarantee that the PLC applies the values in the same
cycle. Only the two item codes measured to come from the PLC itself with no effect on that item (`DeviceInvalidAccess`, `DeviceInvalidOffset`) are `notWritten`; every other code is `unknown`.

`iecode ads symbols --online --target <netid> [--port 851] --filter <text> [--json]` (Windows only) lists the symbols of the running PLC instead of the build output: a filter is required, at most 500 symbols are returned, the total is reported. It is a command of its own, not an op of the watch host, because uploading the whole symbol table is slow and would stall a running watch.

A `read` request with an integer `depth` (protocol 2, clamped to 1..5) answers a structure, function block instance or array with `members` (`{"name","type","value","error"}` per value leaf, `name` is the full instance path, `value` and `error` of the item itself are null) and `notes` (`omittedMembers`, `omittedElements`, `notExpanded`). The leaves come from one sum read; at most 200 members and 20 elements per array are read, pointers, references and interfaces are listed under `notExpanded`. A single value answers as before, and a request without `depth` is unchanged.

Protocol versions (the `hello` event carries the number):

| Protocol | Ops | Since |
|---|---|---|
| 1 | `watch`, `read`, `write`, `interval` | first release |
| 2 | + `writeMany` (batch write), `read` with `depth` (struct read), `ads symbols --online` | next release (not frozen until it ships) |

A client accepts every protocol from 1 up to its own and switches off only the features an older host lacks; a host newer than the client is refused.

Good to know: the value a `write` replies with is read right after the write, not proof that it stays; a PLC program
may overwrite or reset it within ~200 ms. The first failing call to a target that stopped answering
blocks for the 5 s ADS client timeout, so a request on stdin can wait up to 5 s. Reading by name sends every name in
every cycle, so the load grows with symbols × rate; until measured on your network, keep 200 symbols at 100 ms or slower.

### MCP bridge for Claude Code

`iecode mcp` is not meant to be typed: Claude Code starts it (the IECode extension's **Connect Claude Code** command registers it with
`claude mcp add -s user iecode -- <path to iecode.exe> mcp`). It speaks MCP over stdin and stdout (newline-delimited JSON-RPC, protocol
version 2025-11-25), logs to stderr and ends when stdin closes. It has no ADS code: it answers `initialize` and `ping` itself and forwards
`tools/list`, `tools/call` and cancels to the VS Code window whose workspace folder contains its working directory (longest folder wins).

- **Discovery:** each serving window writes `%LOCALAPPDATA%\iecode\mcp\v1\instances\<id>.json` (folders, pipe name, a per-window secret, the
  protocol range it speaks) and listens on `\\.\pipe\iecode-mcp-<id>`. The bridge proves it knows the secret in a mutual HMAC-SHA256
  handshake before any MCP line; the secret is never sent. `tools.json` next to it lets the tools stay listed while no window is open.
- **Which window:** chosen again for every tool call. No window: a tool error naming the folder (and the call works once the window opens, no
  restart of Claude). Two windows on the same folder: a conflict error, nothing is sent. A window that does not answer (for example paused
  in a debugger): "did not answer", nothing is sent, also not to a shorter folder.
- **A call that loses its window** is reported as "may or may not have run" and never sent again.
- Frames are at most 1 048 576 bytes per line; at most 32 calls are open at once.

## JSON output

```json
{ "command": "build", "ok": false, "exitCode": 10, "durationMs": 18412, "twinCat": "3.1.4024.66",
  "data": { "builds": [ { "platform": "TwinCAT RT (x64)", "ok": false, "errors": 1, "warnings": 0, "staticAnalysisOnly": false } ] },
  "diagnostics": [ { "severity": "error", "code": "C0077", "message": "Unknown type: 'fSped'",
                     "file": "C:\\…\\FB_Motor.TcPOU", "project": "PLC1", "line": 2, "column": 13 } ],
  "messages": [ "…" ] }
```

A diagnostic that causes the others (a library that is not installed or cannot be opened) has `"rootCause": true`;
`build` and `check` print these first. `staticAnalysisOnly` is `true` when every error of a build is a static
analysis finding (`SAxxxx`); the exit code stays 10.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | Failed |
| 2 | Invalid arguments |
| 3 | File, project or symbol not found |
| 10 | Build / check failed |
| 11 | Activation failed |
| 12 | Library operation failed |
| 13 | Protection failed |
| 14 | User management (user DB, login) failed |
| 15 | Requested TwinCAT version not installed |
| 16 | Target / ADS error |
| 17 | Timeout |
| 18 | IO links changed (`io diff --fail-on-change`) |
| 19 | ADS interface changed (`ads diff --fail-on-change`) |
| 20 | Command needs Windows with TwinCAT |
| 21 | Files need formatting (`format --check`) |
| 22 | Lint findings (`lint`, level set by `--fail-on`) |
| 99 | Unexpected error |
| 130 | Cancelled / confirmation needed (`--yes`) |

## How it works

- `IECode.Core` (any OS): solution, `.tsproj`/`.tspproj` and `.plcproj` reading, library reference edits,
  version and NetId parsing, library repository scan, output. Fully unit-tested.
- `IECode.Automation` (Windows at runtime): starts the XAE shell through its DTE ProgID and drives EnvDTE and
  the TwinCAT Automation Interface with **COM late binding**. No Beckhoff or Microsoft interop assemblies are
  referenced or shipped; the components installed with TwinCAT are used. A COM message filter retries calls
  while the shell is busy, the shell runs hidden with silent mode, and it's always closed at the end.
  The shell process iecode started is watched for modal dialogs (known ones are confirmed, others cancelled after
  10 s, then closed, then the shell is ended), put into a kill-on-close job so it ends with iecode, and recorded in
  `%LOCALAPPDATA%\iecode\shells` for `iecode shells`.
  RepTool is used for library install/uninstall, `Beckhoff.TwinCAT.Ads` (MIT) for ADS.
- `IECode.Cli`: `iecode` command line (System.CommandLine).

## Develop

```bash
cd cli
dotnet build IECode.slnx
dotnet test --solution IECode.slnx
dotnet run --project src/IECode.Cli -- lib list ../extension
```

The XAE-driven commands can only be tested on Windows with TwinCAT XAE. They have not been run against a real
TwinCAT installation yet. Please report what works and what doesn't, with the TwinCAT version.
