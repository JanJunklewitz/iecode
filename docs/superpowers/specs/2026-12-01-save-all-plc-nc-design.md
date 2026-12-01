# Save All Independent: PLC projects and NC axes

## Intent

The "Save All Devices as Independent Project Files" button (the save-all icon in the IO-Link view) should move
everything TwinCAT can store as an independent file in one click. Today it covers EtherCAT boxes, OPC UA objects
and PLC instances, but a PLC project that is still stored inside the `.tsproj` is only listed as skipped, and NC
axes are not handled at all. Users then have to finish the job by hand in TwinCAT.

## Goals

- One click moves: IO boxes, OPC UA objects, **PLC projects stored in the `.tsproj`**, their PLC instances, and
  **NC axes** (an NC task still inline in the `.tsproj` is only listed).
- The files and references look exactly like the ones TwinCAT writes when the user does the same by hand.

## Non-goals

- No new per-area menu entries ("only PLC", "only NC"). The existing single actions in the `...` menu stay as they
  are.
- No support for non-EtherCAT boxes (e.g. USB boxes); they stay inline and are listed, as today.

## Anti-goals

- Files that TwinCAT XAE cannot open or that lose links/mappings. Any doubt about the format: keep the item inline
  and list it.

## Approaches

1. **Extend the shared plan (`planSaveAllIndependent`)** with a PLC-project step and an NC-axis step. Both the
   toolbar button and the per-system context menu use this function, so both get the new behaviour. Chosen:
   smallest change, matches "the all button is what matters".
2. Separate commands per area, chained by the button. Rejected: more UI surface the user did not ask for.
3. Drive TwinCAT XAE via automation to save independently. Rejected: needs a running XAE, slow, and the extension
   edits files directly everywhere else.

## Design

- **PLC project:** an inline `<Project Name="X" …>` under `<Plc>` in the `.tsproj` becomes `_Config/PLC/X.xti`
  (root class as TwinCAT writes it, `CNestedPlcProjDef`), the `.tsproj` keeps a reference. An existing stale file
  at that path is overwritten only if nothing references it. The instance is then moved in the same run by the
  existing `extractPlcInstance`.
- **NC:** an NC task inline in the `.tsproj` is only listed as skipped (no reference format for it; save it as
  independent file in TwinCAT first). Each inline `<Axis>` in
  the NC file becomes `_Config/NC/Axes/<Name>.xti` (root class `CNcAxisDef`), the NC file keeps a reference.
- Data types and mappings follow the item the way TwinCAT moves them; the exact stub and mapping layout is taken
  from a reference diff made by hand in TwinCAT XAE 4024 (see below).
- Path-length limit and the skip list work as for boxes.

## Reference

The exact format (reference stubs in `.tsproj`/`NC.xti`, which mappings move, instance file layout) is taken from a
before/after diff of a real project in which the PLC projects and an NC axis were saved as independent files by
hand in TwinCAT XAE. Test fixtures are built from that diff with all project-specific names replaced.

What TwinCAT XAE 4024 wrote (reference diff, 2026-12-01):

- **PLC project file** `_Config/PLC/<Project>.xti`: root `ClassName="CNestedPlcProjDef"`, no data types, no
  mappings; the `<Project …>` element with all its attributes, its `<Instance …>` replaced by
  `<Instance File="<Instance name>.xti"/>`. The `.tsproj` keeps `<Project File="<Project>.xti"/>` in place.
- **PLC instance file** `_Config/<Project>/<Instance name>.xti` (a folder named after the **project**, not the
  folder of the project file: `Plc2 Instance.xti` went to `_Config/Plc2/`; `Plc Instance.xti` landed in
  `_Config/PLC/` only because Windows paths ignore case). Root `ClassName="CTComPlcObjDef"`, the data types it uses,
  the instance body with `<Name>__FILENAME__</Name>`, and the `.tsproj` owner `TIPC^<Project>^<Instance name>`
  moved to a nameless `<OwnerA>` in its own `<Mappings>`. Attributes such as `TmcPath` stay unchanged (they are
  relative to the `.tsproj`). The existing `extractPlcInstance` and the reader in `iotree.ts` assume the instance
  sits next to the project file; both must follow the `_Config/<Project>/` rule.
- **`.tsproj`** afterwards: data types no longer used are dropped (here: all), the PLC owners leave `<Mappings>`.
- **NC axis file** `_Config/NC/Axes/<Axis name>.xti`: root `ClassName="CNcAxisDef" SubType="1"` (all reference
  axes have `AxisType="1"`), the data types it uses, the `<Axis …>` element with all attributes (including
  `GroupId`) and `<Name>__FILENAME__</Name>`, and the owner `Axes^<Axis name>` of `NC.xti` as a nameless `<OwnerA>`.
- **`NC.xti`** afterwards: `<Axis File="<Axis name>.xti" Id="<Id>"/>` (only `File` and `Id`, in that order), unused
  data types dropped, the moved owners removed (the whole `<Mappings>` when empty).
- Builder's call: axes with an `AxisType` other than 1 stay inline and are listed (SubType mapping unverified).

## Left to the builder

- Order of steps inside one run (NC task before axes, PLC project before instance).
- How skipped items are worded.
