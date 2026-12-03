import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, promises as fs } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { checkPlanUnchanged, findPlanConflicts, findUnreferencedFiles, MAX_XTI_PATH, planSaveAllIndependent, selectSaveAllBatch, writeSaveAllPlan, writeSaveAllPlans } from '../src/core/independentFiles';
import { readProject, buildTree, treeToYaml } from '../src/core/iotree';

const read = (f: string) => fs.readFile(f, 'utf8').catch(() => undefined);

const TSPROJ = `<?xml version="1.0"?>
<TcSmProject>
\t<Project>
\t\t<Io>
\t\t\t<Device File="Device 1 (EtherCAT).xti" Id="1"/>
\t\t\t<Device Id="2" RemoteName="Device 2 (Inline)">
\t\t\t\t<Name>Device 2 (Inline)</Name>
\t\t\t\t<Box File="Kept By Inline Device.xti" Id="9"/>
\t\t\t</Device>
\t\t</Io>
\t</Project>
</TcSmProject>`;

// A coupler with a digital terminal, a serial terminal (BoxType 9101), a disabled terminal and a junction that
// holds a box whose name has a '/'. One data type and one image only the moved boxes use, one the device keeps.
const DEVICE = `<?xml version="1.0"?>
<TcSmItem TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CDevEtherCATDef" SubType="111">
\t<DataTypes>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-000000000001}">ARRAY [0..3] OF BIT</Name>
\t\t</DataType>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-000000000002}">DEVICE TYPE</Name>
\t\t</DataType>
\t</DataTypes>
\t<ImageDatas>
\t\t<ImageData Id="1000">aa</ImageData>
\t\t<ImageData Id="1001">bb</ImageData>
\t</ImageDatas>
\t<Device Id="1" DevType="111">
\t\t<Name>__FILENAME__</Name>
\t\t<Image Id="1" AddrType="1" ImageType="1">
\t\t\t<Var><Type GUID="{00000000-0000-0000-0000-000000000002}">DEVICE TYPE</Type></Var>
\t\t</Image>
\t\t<Box Id="1" BoxType="9099">
\t\t\t<Name>Coupler (EK1100)</Name>
\t\t\t<ImageId>1000</ImageId>
\t\t\t<EtherCAT Type="EK1100"/>
\t\t\t<Box Id="2" BoxType="9099">
\t\t\t\t<Name>Inputs (EL1004)</Name>
\t\t\t\t<ImageId>1001</ImageId>
\t\t\t\t<EtherCAT Type="EL1004" PortABoxInfo="#x00000001">
\t\t\t\t\t<Pdo Name="Inputs"><Entry Name="Input 1"><Type GUID="{00000000-0000-0000-0000-000000000001}">ARRAY [0..3] OF BIT</Type></Entry></Pdo>
\t\t\t\t</EtherCAT>
\t\t\t</Box>
\t\t\t<Box Id="3" BoxType="9101">
\t\t\t\t<Name>Serial (EL6001)</Name>
\t\t\t\t<EtherCAT Type="EL6001" PortABoxInfo="#x00000002"/>
\t\t\t</Box>
\t\t\t<Box Id="4" Disabled="true" BoxType="9099">
\t\t\t\t<Name>Spare (EL2004)</Name>
\t\t\t\t<EtherCAT Type="EL2004" PortABoxInfo="#x00000003"/>
\t\t\t</Box>
\t\t\t<Box Id="5" BoxType="9099">
\t\t\t\t<Name>Junction (EK1122)</Name>
\t\t\t\t<EtherCAT Type="EK1122" PortABoxInfo="#x00000004"/>
\t\t\t\t<Box Id="6" BoxType="9099">
\t\t\t\t\t<Name>Drive A/B</Name>
\t\t\t\t\t<EtherCAT Type="Drive" PortABoxInfo="#x00000005"/>
\t\t\t\t</Box>
\t\t\t</Box>
\t\t</Box>
\t</Device>
\t<Mappings>
\t\t<OwnerA Name="TIPC^Plc^Plc Instance">
\t\t\t<OwnerB Name="TIID^Device 1 (EtherCAT)^Coupler (EK1100)^Inputs (EL1004)">
\t\t\t\t<Link VarA="PlcTask Inputs^MAIN.bIn" VarB="Inputs^Input 1"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t</Mappings>
</TcSmItem>
`;

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'iecode-indep-'));
  writeFileSync(join(dir, 'Sys.tsproj'), TSPROJ);
  mkdirSync(join(dir, '_Config', 'IO'), { recursive: true });
  writeFileSync(join(dir, '_Config', 'IO', 'Device 1 (EtherCAT).xti'), DEVICE);
  return dir;
}

test('save all: every inline box moves into its own file, nested ones into the folder of their parent', async () => {
  const dir = project();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const io = join(dir, '_Config', 'IO');
    const yaml = async () => { const s = await readProject(tsproj, read); return treeToYaml(buildTree(s.links, s.boxes)); };
    const before = await yaml();

    const plan = await planSaveAllIndependent(tsproj, read);
    const coupler = join(io, 'Device 1 (EtherCAT)', 'Coupler (EK1100).xti');
    const sub = join(io, 'Device 1 (EtherCAT)', 'Coupler (EK1100)');
    assert.deepEqual(plan.created.map(c => c.file).sort(), [
      coupler,
      join(sub, 'Inputs (EL1004).xti'),
      join(sub, 'Junction (EK1122).xti'),
      join(sub, 'Junction (EK1122)', 'Drive A%_2FB.xti'),
      join(sub, 'Serial (EL6001).xti'),
      join(sub, 'Spare (EL2004).xti'),
    ].sort());
    assert.deepEqual(plan.changed.map(c => c.file), [join(io, 'Device 1 (EtherCAT).xti')]);
    assert.deepEqual(plan.replaced, []);
    assert.equal(plan.skipped.length, 1);
    assert.match(plan.skipped[0], /^Device 2 \(Inline\): device stored in the \.tsproj/);

    await writeSaveAllPlan(plan);
    const device = readFileSync(join(io, 'Device 1 (EtherCAT).xti'), 'utf8');
    assert.match(device, /\t\t<Box File="Coupler \(EK1100\)\.xti" Id="1"\/>\n\t<\/Device>/);
    // The device keeps only what it still uses itself.
    assert.ok(device.includes('DEVICE TYPE</Name>') && !device.includes('ARRAY [0..3] OF BIT</Name>'));
    assert.ok(!device.includes('<ImageDatas>'));

    const couplerXti = readFileSync(coupler, 'utf8');
    assert.match(couplerXti, /\n\t\t<Box File="Inputs \(EL1004\)\.xti" Id="2">\n\t\t\t<EtherCAT PortABoxInfo="#x00000001"\/>\n\t\t<\/Box>/);
    assert.ok(couplerXti.includes('<Box File="Junction (EK1122).xti" Id="5">'));
    assert.ok(!couplerXti.includes('ARRAY [0..3] OF BIT'), 'the type moved on with the terminal');
    assert.ok(couplerXti.includes('<ImageData Id="1000">aa</ImageData>') && !couplerXti.includes('bb'));

    const serial = readFileSync(join(sub, 'Serial (EL6001).xti'), 'utf8');
    assert.match(serial, /ClassName="CEL60xxDef" SubType="9101"/);
    assert.match(readFileSync(join(sub, 'Spare (EL2004).xti'), 'utf8'), /<Box Id="4" Disabled="true" BoxType="9099">\n\t\t<Name>__FILENAME__<\/Name>/);
    // A name the file name cannot spell stays written out.
    assert.ok(readFileSync(join(sub, 'Junction (EK1122)', 'Drive A%_2FB.xti'), 'utf8').includes('<Name>Drive A/B</Name>'));

    assert.equal(await yaml(), before);
    const again = await planSaveAllIndependent(tsproj, read);
    assert.equal(again.created.length + again.changed.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: an unreferenced file in the way is replaced, two boxes for one file are refused', async () => {
  const dir = project();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const stale = join(dir, '_Config', 'IO', 'Device 1 (EtherCAT)', 'Coupler (EK1100).xti');
    mkdirSync(dirname(stale), { recursive: true });
    writeFileSync(stale, '<?xml version="1.0"?>\n<TcSmItem/>\n');
    assert.deepEqual((await planSaveAllIndependent(tsproj, read)).replaced, [stale]);

    const twice = DEVICE.replace('<Name>Spare (EL2004)</Name>', '<Name>Inputs (EL1004)</Name>');
    writeFileSync(join(dir, '_Config', 'IO', 'Device 1 (EtherCAT).xti'), twice);
    await assert.rejects(planSaveAllIndependent(tsproj, read), /Two items would be saved as .*Inputs \(EL1004\)\.xti/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// An OPC UA client device with its server object inline: a folder object with two variables, one using a data type
// only it needs, and a second folder object. The server object itself is the next level to move.
const OPCUA_TSPROJ = `<?xml version="1.0"?>
<TcSmProject>
\t<Project>
\t\t<Io>
\t\t\t<Device File="Device 3 (OPC UA).xti" Id="3"/>
\t\t</Io>
\t\t<Plc>
\t\t\t<Project File="Plc.xti"/>
\t\t</Plc>
\t</Project>
</TcSmProject>`;

const OPCUA_DEVICE = `<?xml version="1.0"?>
<TcSmItem TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CTComEthDevDef" SubType="160">
\t<DataTypes>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-0000000000A1}">OpcUa_ModeEnum</Name>
\t\t</DataType>
\t</DataTypes>
\t<ImageDatas>
\t\t<ImageData Id="1000">server</ImageData>
\t\t<ImageData Id="1001">object</ImageData>
\t\t<ImageData Id="1002">variable</ImageData>
\t</ImageDatas>
\t<Device Id="3" DevType="160">
\t\t<Name>__FILENAME__</Name>
\t\t<Module Id="#x01010030" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">
\t\t\t<Name>Server@Host</Name>
\t\t\t<ImageId>1000</ImageId>
\t\t\t<Module Id="#x01010040" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">
\t\t\t\t<Name>DeviceSet.Zone</Name>
\t\t\t\t<ImageId>1001</ImageId>
\t\t\t\t<Module Id="#x01010100" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">
\t\t\t\t\t<Name>DeviceSet.Zone.Mode</Name>
\t\t\t\t\t<ImageId>1002</ImageId>
\t\t\t\t\t<TmcDesc><Type GUID="{00000000-0000-0000-0000-0000000000A1}">OpcUa_ModeEnum</Type></TmcDesc>
\t\t\t\t\t<Comment><![CDATA[EUInformation:
\t\tDisplayName: l/min]]></Comment>
\t\t\t\t</Module>
\t\t\t\t<Module Id="#x01010110" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">
\t\t\t\t\t<Name>DeviceSet.Zone.Flow</Name>
\t\t\t\t\t<ImageId>1002</ImageId>
\t\t\t\t</Module>
\t\t\t</Module>
\t\t\t<Module Id="#x01010050" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">
\t\t\t\t<Name>Types.DataTypes</Name>
\t\t\t\t<ImageId>1001</ImageId>
\t\t\t</Module>
\t\t</Module>
\t</Device>
</TcSmItem>
`;

// A PLC project with its instance inline; the instance owns one data type and the links of the instance.
const PLC = `<?xml version="1.0"?>
<TcSmItem TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CNestedPlcProjDef">
\t<DataTypes>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-0000000000B1}">ST_Io</Name>
\t\t</DataType>
\t</DataTypes>
\t<Project Name="Plc" AmsPort="851">
\t\t<Instance Id="#x08502000" KeepUnrestoredLinks="1" TmcPath="Plc.tmc">
\t\t\t<Name>Plc Instance</Name>
\t\t\t<TmcDesc><Type GUID="{00000000-0000-0000-0000-0000000000B1}">ST_Io</Type></TmcDesc>
\t\t\t<Contexts>
\t\t\t\t<Context><Id>0</Id></Context>
\t\t\t</Contexts>
\t\t</Instance>
\t</Project>
\t<Mappings>
\t\t<OwnerA Name="Plc Instance">
\t\t\t<OwnerB Name="TIID^Device 3 (OPC UA)^Server@Host^DeviceSet.Zone^DeviceSet.Zone.Flow">
\t\t\t\t<Link VarA="PlcTask Inputs^MAIN.rFlow" VarB="Inputs^Value"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t</Mappings>
</TcSmItem>
`;

function opcUaProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'iecode-indep-'));
  writeFileSync(join(dir, 'Sys.tsproj'), OPCUA_TSPROJ);
  mkdirSync(join(dir, '_Config', 'IO'), { recursive: true });
  mkdirSync(join(dir, '_Config', 'PLC'), { recursive: true });
  writeFileSync(join(dir, '_Config', 'IO', 'Device 3 (OPC UA).xti'), OPCUA_DEVICE);
  writeFileSync(join(dir, '_Config', 'PLC', 'Plc.xti'), PLC);
  return dir;
}

test('save all: the OPC UA server and its objects move into their own files, the nodes below them stay inline', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const io = join(dir, '_Config', 'IO');
    const server = join(io, 'Device 3 (OPC UA)', 'Server@Host.xti');
    const sub = join(io, 'Device 3 (OPC UA)', 'Server@Host');
    const plan = await planSaveAllIndependent(tsproj, read);
    assert.deepEqual(plan.created.map(c => c.file).filter(f => f.startsWith(io)).sort(), [
      server,
      join(sub, 'DeviceSet.Zone.xti'),
      join(sub, 'Types.DataTypes.xti'),
    ].sort());
    assert.deepEqual(plan.skipped, [], 'nodes kept inline by the depth limit are not listed');
    await writeSaveAllPlan(plan);

    const device = readFileSync(join(io, 'Device 3 (OPC UA).xti'), 'utf8');
    assert.match(device, /\t\t<Name>__FILENAME__<\/Name>\n\t\t<Module File="Server@Host\.xti"\/>\n\t<\/Device>/);
    assert.ok(!device.includes('<DataTypes>') && !device.includes('<ImageDatas>'));

    const serverXti = readFileSync(server, 'utf8');
    assert.match(serverXti, /<TcSmItem TcSmVersion="1\.0" TcVersion="3\.1\.4024\.66" ClassName="CTComOpcUaObjDef">/);
    assert.match(serverXti, /\n\t<Module Id="#x01010030" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">\n\t\t<Name>__FILENAME__<\/Name>\n\t\t<ImageId>1000<\/ImageId>\n\t\t<Module File="DeviceSet\.Zone\.xti"\/>\n\t\t<Module File="Types\.DataTypes\.xti"\/>\n\t<\/Module>/);
    assert.ok(serverXti.includes('<ImageData Id="1000">server</ImageData>') && !serverXti.includes('variable'));

    const zone = readFileSync(join(sub, 'DeviceSet.Zone.xti'), 'utf8');
    assert.match(zone, /\n\t\t<Module Id="#x01010100" KeepUnrestoredLinks="2" TcSmClass="CTComOpcUaObjDef">\n\t\t\t<Name>DeviceSet\.Zone\.Mode<\/Name>/, 'the variable stays inline in its object');
    assert.ok(zone.includes('<Name>DeviceSet.Zone.Flow</Name>') && !zone.includes('File="'));
    assert.ok(zone.includes('OpcUa_ModeEnum</Name>'), 'the data type moved on with the inline variable');
    assert.ok(zone.includes('\n\t\t\t<Comment><![CDATA[EUInformation:\n\t\tDisplayName: l/min]]></Comment>\n'), 'a multi-line text keeps its lines');
    assert.ok(zone.includes('>object</ImageData>') && zone.includes('>variable</ImageData>'), 'the images of the inline variables moved too');
    assert.ok(!existsSync(join(sub, 'DeviceSet.Zone')), 'no folder below the folder of the server');

    const again = await planSaveAllIndependent(tsproj, read);
    assert.equal(again.created.length + again.changed.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: an object whose file path would be too long for TwinCAT stays inline and is listed', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const io = join(dir, '_Config', 'IO');
    const long = 'Types.' + 'L'.repeat(220);
    writeFileSync(join(io, 'Device 3 (OPC UA).xti'), OPCUA_DEVICE.replace('<Name>Types.DataTypes</Name>', `<Name>${long}</Name>`));
    const plan = await planSaveAllIndependent(tsproj, read);
    assert.ok(!plan.created.some(c => c.file.includes(long)));
    assert.equal(plan.skipped.length, 1);
    assert.match(plan.skipped[0], new RegExp(`^${long} in .*Server@Host\\.xti: its file path would have \\d+ characters, TwinCAT handles at most ${MAX_XTI_PATH}`));
    const server = plan.created.find(c => c.file.endsWith(join('Device 3 (OPC UA)', 'Server@Host.xti')))!;
    assert.ok(server.text.includes(`<Name>${long}</Name>`), 'the object stays inline in its parent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: variables directly below the OPC UA server move into its folder', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const io = join(dir, '_Config', 'IO');
    // A server whose variables hang right below it, without object nodes in between.
    const flat = OPCUA_DEVICE
      .replace(/\t\t\t<Module Id="#x01010040"[\s\S]*?\t\t\t\t<Module Id="#x01010100"/, '\t\t\t\t<Module Id="#x01010100"')
      .replace(/(\t\t\t\t\t<ImageId>1002<\/ImageId>\n\t\t\t\t<\/Module>\n)\t\t\t<\/Module>\n/, '$1');
    assert.ok(!flat.includes('<Name>DeviceSet.Zone</Name>'), 'fixture: the object node is gone');
    writeFileSync(join(io, 'Device 3 (OPC UA).xti'), flat);
    const plan = await planSaveAllIndependent(tsproj, read);
    const sub = join(io, 'Device 3 (OPC UA)', 'Server@Host');
    assert.deepEqual(plan.created.map(c => c.file).filter(f => dirname(f) === sub).sort(), [
      join(sub, 'DeviceSet.Zone.Flow.xti'),
      join(sub, 'DeviceSet.Zone.Mode.xti'),
      join(sub, 'Types.DataTypes.xti'),
    ].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: the PLC instance moves next to its project, with its data types and links', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const plcDir = join(dir, '_Config', 'PLC');
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    assert.equal(before.length, 1);

    const plan = await planSaveAllIndependent(tsproj, read);
    assert.ok(plan.created.some(c => c.file === join(plcDir, 'Plc Instance.xti')));
    assert.ok(plan.changed.some(c => c.file === join(plcDir, 'Plc.xti')));
    await writeSaveAllPlan(plan);

    assert.equal(readFileSync(join(plcDir, 'Plc.xti'), 'utf8'), `<?xml version="1.0"?>
<TcSmItem TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CNestedPlcProjDef">
\t<Project Name="Plc" AmsPort="851">
\t\t<Instance File="Plc Instance.xti"/>
\t</Project>
</TcSmItem>
`);
    const instance = readFileSync(join(plcDir, 'Plc Instance.xti'), 'utf8');
    assert.match(instance, /ClassName="CTComPlcObjDef">\n\t<DataTypes>\n\t\t<DataType>\n\t\t\t<Name GUID="\{00000000-0000-0000-0000-0000000000B1\}">ST_Io<\/Name>/);
    assert.match(instance, /\n\t<Instance Id="#x08502000" KeepUnrestoredLinks="1" TmcPath="Plc\.tmc">\n\t\t<Name>__FILENAME__<\/Name>\n/);
    assert.match(instance, /\t<\/Instance>\n\t<Mappings>\n\t\t<OwnerA>\n\t\t\t<OwnerB Name="TIID\^Device 3/);
    assert.equal(instance.indexOf('<Mappings>'), instance.lastIndexOf('<Mappings>'));

    assert.deepEqual(await links(), before);
    const again = await planSaveAllIndependent(tsproj, read);
    assert.equal(again.created.length + again.changed.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: the instance of a project named unlike its folder goes to _Config/<project>', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    rmSync(join(dir, '_Config', 'PLC', 'Plc.xti'));
    writeFileSync(tsproj, OPCUA_TSPROJ.replace('<Project File="Plc.xti"/>', '<Project File="Plc2.xti"/>'));
    writeFileSync(join(dir, '_Config', 'PLC', 'Plc2.xti'), PLC.replace('Project Name="Plc"', 'Project Name="Plc2"').replace(/Plc Instance/g, 'Plc2 Instance'));
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    assert.equal(before.length, 1);

    const plan = await planSaveAllIndependent(tsproj, read);
    assert.ok(plan.created.some(c => c.file === join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti')));
    await writeSaveAllPlan(plan);

    assert.deepEqual(await links(), before);
    assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A .tsproj with an inline device and an inline PLC project with its instance; one link of the instance to the
// device, one between two IO devices.
const PLC_TSPROJ_ROOT = '<TcSmProject xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.beckhoff.com/schemas/2012/07/TcSmProject" TcSmVersion="1.0" TcVersion="3.1.4024.66" TcVersionFixed="true">';
const PLC_TSPROJ = `<?xml version="1.0"?>
${PLC_TSPROJ_ROOT}
\t<DataTypes>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-0000000000C1}">ST_Dev</Name>
\t\t</DataType>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-0000000000B1}">ST_Io</Name>
\t\t</DataType>
\t</DataTypes>
\t<Project>
\t\t<Io>
\t\t\t<Device Id="4" DevType="111">
\t\t\t\t<Name>Device 4 (Inline)</Name>
\t\t\t\t<Image Id="1" AddrType="1" ImageType="1">
\t\t\t\t\t<Var><Type GUID="{00000000-0000-0000-0000-0000000000C1}">ST_Dev</Type></Var>
\t\t\t\t</Image>
\t\t\t</Device>
\t\t</Io>
\t\t<Plc>
\t\t\t<Project Name="Plc2" AmsPort="852">
\t\t\t\t<Instance Id="#x08502000" KeepUnrestoredLinks="1" TmcPath="..\\Plc2.tmc">
\t\t\t\t\t<Name>Plc2 Instance</Name>
\t\t\t\t\t<TmcDesc><Type GUID="{00000000-0000-0000-0000-0000000000B1}">ST_Io</Type></TmcDesc>
\t\t\t\t</Instance>
\t\t\t</Project>
\t\t</Plc>
\t</Project>
\t<Mappings>
\t\t<OwnerA Name="TIID^Device 4 (Inline)">
\t\t\t<OwnerB Name="TIID^Device 5 (Inline)">
\t\t\t\t<Link VarA="Inputs^In" VarB="Outputs^Out"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t\t<OwnerA Name="TIPC^Plc2^Plc2 Instance">
\t\t\t<OwnerB Name="TIID^Device 4 (Inline)">
\t\t\t\t<Link VarA="PlcTask Inputs^MAIN.stIn" VarB="Inputs^In"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t</Mappings>
</TcSmProject>
`;

function plcProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'iecode-indep-'));
  writeFileSync(join(dir, 'Sys.tsproj'), PLC_TSPROJ);
  mkdirSync(join(dir, '_Config', 'PLC'), { recursive: true });
  writeFileSync(join(dir, '_Config', 'PLC', 'Plc2.xti'), '<?xml version="1.0"?>\n<TcSmItem/>\n');
  return dir;
}

test('save all: a PLC project stored in the .tsproj moves to _Config/PLC, its instance to _Config/<project>', async () => {
  const dir = plcProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    assert.equal(before.length, 2);

    const plan = await planSaveAllIndependent(tsproj, read);
    assert.deepEqual(plan.created.map(c => c.file), [join(dir, '_Config', 'PLC', 'Plc2.xti'), join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti')]);
    assert.deepEqual(plan.changed.map(c => c.file), [tsproj]);
    assert.deepEqual(plan.replaced, [join(dir, '_Config', 'PLC', 'Plc2.xti')]);
    assert.ok(!plan.skipped.some(s => s.includes('stored in the .tsproj') && s.includes('Plc2')));
    await writeSaveAllPlan(plan);

    assert.equal(readFileSync(join(dir, '_Config', 'PLC', 'Plc2.xti'), 'utf8'), `<?xml version="1.0"?>
<TcSmItem xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.beckhoff.com/schemas/2012/07/TcSmProject" TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CNestedPlcProjDef">
\t<Project Name="Plc2" AmsPort="852">
\t\t<Instance File="Plc2 Instance.xti"/>
\t</Project>
</TcSmItem>
`);
    const inst = readFileSync(join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti'), 'utf8');
    assert.match(inst, /ClassName="CTComPlcObjDef">\n\t<DataTypes>[\s\S]*ST_Io/);
    assert.match(inst, /\n\t\t<Name>__FILENAME__<\/Name>\n/);
    assert.match(inst, /TmcPath="\.\.\\Plc2\.tmc"/);
    assert.match(inst, /\t<Mappings>\n\t\t<OwnerA>\n\t\t\t<OwnerB Name="TIID\^/);
    const ts = readFileSync(tsproj, 'utf8');
    assert.match(ts, /\n\t\t<Plc>\n\t\t\t<Project File="Plc2\.xti"\/>\n\t\t<\/Plc>\n/);
    assert.ok(ts.includes('ST_Dev') && !ts.includes('ST_Io') && !ts.includes('TIPC^Plc2'));
    assert.ok(ts.includes('<OwnerA Name="TIID^'), 'the link between IO devices stays');
    assert.ok(ts.startsWith(`<?xml version="1.0"?>\n${PLC_TSPROJ_ROOT}\n`));

    assert.deepEqual(await links(), before);
    assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a PLC project keeps the byte order mark and line breaks of the .tsproj', async () => {
  const dir = plcProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(tsproj, '﻿' + PLC_TSPROJ.replace(/\n/g, '\r\n'));
    const plan = await planSaveAllIndependent(tsproj, read);
    for (const t of [...plan.created, ...plan.changed].map(c => c.text)) {
      assert.ok(t.startsWith('﻿<?xml') && !/[^\r]\n/.test(t));
    }
    assert.ok(plan.changed[0].text.includes('\t\t\t<Project File="Plc2.xti"/>\r\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a referenced file in the way of a PLC project is refused', async () => {
  const dir = plcProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(tsproj, PLC_TSPROJ.replace('\t\t<Plc>\n', '\t\t<Plc>\n\t\t\t<Project File="Plc2.xti"/>\n'));
    await assert.rejects(planSaveAllIndependent(tsproj, read), /Plc2\.xti is already referenced by another item\. Rename the PLC project first/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NC_TSPROJ = `<?xml version="1.0"?>
${PLC_TSPROJ_ROOT}
\t<Project>
\t\t<Io>
\t\t\t<Device Id="4" DevType="111">
\t\t\t\t<Name>Device 4 (Inline)</Name>
\t\t\t</Device>
\t\t</Io>
\t\t<NC File="NC.xti"/>
\t</Project>
</TcSmProject>
`;
const NC_ROOT = '<TcSmItem xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.beckhoff.com/schemas/2012/07/TcSmProject" TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CNcSafTaskDef">';
const NC_XTI = `<?xml version="1.0"?>
${NC_ROOT}
\t<DataTypes>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-0000000000E1}">ST_Enc</Name>
\t\t</DataType>
\t\t<DataType>
\t\t\t<Name GUID="{00000000-0000-0000-0000-0000000000E2}">ST_OnlyA</Name>
\t\t</DataType>
\t</DataTypes>
\t<NC>
\t\t<SafTask Id="1" Prio="2">
\t\t\t<Name>NcTask</Name>
\t\t</SafTask>
\t\t<Axis Id="2" CreateSymbols="true" AxisType="1">
\t\t\t<Name>Axis A</Name>
\t\t\t<Vars><Type GUID="{00000000-0000-0000-0000-0000000000E1}">ST_Enc</Type><Type GUID="{00000000-0000-0000-0000-0000000000E2}">ST_OnlyA</Type></Vars>
\t\t</Axis>
\t\t<Axis Id="9" CreateSymbols="true" AxisType="1" GroupId="1">
\t\t\t<Name>Axis B</Name>
\t\t\t<Vars><Type GUID="{00000000-0000-0000-0000-0000000000E1}">ST_Enc</Type></Vars>
\t\t</Axis>
\t\t<Axis Id="10" CreateSymbols="true" AxisType="3">
\t\t\t<Name>Axis C</Name>
\t\t\t<Vars><Type GUID="{00000000-0000-0000-0000-0000000000E1}">ST_Enc</Type></Vars>
\t\t</Axis>
\t</NC>
\t<Mappings>
\t\t<OwnerA Name="Axes^Axis A">
\t\t\t<OwnerB Name="TIID^Device 4 (Inline)">
\t\t\t\t<Link VarA="Enc^In" VarB="Inputs^A"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t\t<OwnerA Name="Axes^Axis B">
\t\t\t<OwnerB Name="TIID^Device 4 (Inline)">
\t\t\t\t<Link VarA="Enc^In" VarB="Inputs^B"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t</Mappings>
</TcSmItem>
`;

function ncProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'iecode-indep-'));
  writeFileSync(join(dir, 'Sys.tsproj'), NC_TSPROJ);
  mkdirSync(join(dir, '_Config', 'NC'), { recursive: true });
  writeFileSync(join(dir, '_Config', 'NC', 'NC.xti'), NC_XTI);
  return dir;
}

test('save all: NC axes move into _Config/NC/Axes with their data types and links', async () => {
  const dir = ncProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    assert.equal(before.length, 2);

    const plan = await planSaveAllIndependent(tsproj, read);
    assert.deepEqual(plan.created.map(c => c.file), [join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti'), join(dir, '_Config', 'NC', 'Axes', 'Axis A.xti')]);
    await writeSaveAllPlan(plan);

    const nc = readFileSync(join(dir, '_Config', 'NC', 'NC.xti'), 'utf8');
    assert.match(nc, /\t\t<Axis File="Axis A\.xti" Id="2"\/>\n\t\t<Axis File="Axis B\.xti" Id="9"\/>\n/);
    assert.ok(nc.includes('ST_Enc') && !nc.includes('ST_OnlyA'));
    assert.ok(nc.includes('<Name>Axis C</Name>') && !nc.includes('Axes^Axis A') && !nc.includes('<Mappings>'));
    assert.match(plan.skipped.join('\n'), /Axis C in .*NC\.xti: AxisType 3 is not supported/);
    const b = readFileSync(join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti'), 'utf8');
    assert.match(b, /ClassName="CNcAxisDef" SubType="1">/);
    assert.match(b, /\n\t<Axis Id="9" CreateSymbols="true" AxisType="1" GroupId="1">\n\t\t<Name>__FILENAME__<\/Name>/);
    assert.match(b, /\t<Mappings>\n\t\t<OwnerA>\n\t\t\t<OwnerB Name="TIID\^/);
    assert.ok(b.includes('ST_Enc') && !b.includes('ST_OnlyA'));
    assert.ok(readFileSync(join(dir, '_Config', 'NC', 'Axes', 'Axis A.xti'), 'utf8').includes('ST_OnlyA'));

    assert.deepEqual(await links(), before);
    assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: an NC task stored in the .tsproj is listed, not moved', async () => {
  const dir = ncProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(tsproj, NC_TSPROJ.replace('<NC File="NC.xti"/>', '<NC>\n\t\t\t<SafTask Id="1">\n\t\t\t\t<Name>InlineTask</Name>\n\t\t\t</SafTask>\n\t\t</NC>'));
    const plan = await planSaveAllIndependent(tsproj, read);
    assert.ok(plan.skipped.includes('NC task InlineTask: stored in the .tsproj (save it as independent file in TwinCAT first)'));
    assert.equal(plan.changed.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unreferenced files: stale .xti and .bak listed, referenced and named files kept', async () => {
  const dir = project();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const io = join(dir, '_Config', 'IO');
    const files = {
      stale: join(io, 'Device 1 (EtherCAT)_old.xti'),
      staleBox: join(io, 'Device 1 (EtherCAT)', 'Old Terminal.xti'),
      bak: join(io, 'Device 1 (EtherCAT).xti.bak'),
      named: join(io, 'Kept By Inline Device.xti'),
      other: join(io, 'notes.txt'),
    };
    mkdirSync(join(io, 'Device 1 (EtherCAT)'), { recursive: true });
    for (const f of Object.values(files)) writeFileSync(f, 'x');
    assert.deepEqual(await findUnreferencedFiles(tsproj, read), [files.bak, files.stale, files.staleBox].sort((a, b) => a.localeCompare(b)));

    await writeSaveAllPlan(await planSaveAllIndependent(tsproj, read));
    assert.ok(existsSync(join(io, 'Device 1 (EtherCAT)', 'Coupler (EK1100).xti')));
    assert.deepEqual(await findUnreferencedFiles(tsproj, read), [files.bak, files.stale, files.staleBox].sort((a, b) => a.localeCompare(b)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const MAPPING_INFO_TSPROJ = `<?xml version="1.0"?>
${PLC_TSPROJ_ROOT}
\t<Project>
\t\t<Plc>
\t\t\t<Project Name="Plc" AmsPort="851">
\t\t\t\t<Instance Id="#x08501000" TmcPath="..\Plc.tmc">
\t\t\t\t\t<Name>Plc Instance</Name>
\t\t\t\t</Instance>
\t\t\t</Project>
\t\t\t<Project Name="Plc2" AmsPort="852">
\t\t\t\t<Instance Id="#x08502000" TmcPath="..\Plc2.tmc">
\t\t\t\t\t<Name>Plc2 Instance</Name>
\t\t\t\t</Instance>
\t\t\t</Project>
\t\t</Plc>
\t</Project>
\t<Mappings>
\t\t<MappingInfo Identifier="{00000000-0000-0000-0000-0000000000A1}" Id="#x02030010"/>
\t\t<MappingInfo Identifier="{00000000-0000-0000-0000-0000000000A2}" Id="#x02030020"/>
\t\t<OwnerA Name="TIPC^Plc^Plc Instance">
\t\t\t<OwnerB Name="TIPC^Plc2^Plc2 Instance">
\t\t\t\t<Link VarA="PlcTask Outputs^Out" VarB="PlcTask Inputs^In"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t\t<OwnerA Name="TIPC^Plc2^Plc2 Instance">
\t\t\t<OwnerB Name="TIPC^Plc^Plc Instance">
\t\t\t\t<Link VarA="PlcTask Outputs^Out" VarB="PlcTask Inputs^In"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t</Mappings>
</TcSmProject>
`;

test('save all: MappingInfo entries stay in the .tsproj when every link owner moves with its PLC project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iecode-indep-'));
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(tsproj, MAPPING_INFO_TSPROJ);
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    assert.equal(before.length, 2);

    const plan = await planSaveAllIndependent(tsproj, read);
    await writeSaveAllPlan(plan);

    const ts = readFileSync(tsproj, 'utf8');
    assert.ok(existsSync(join(dir, '_Config', 'PLC', 'Plc.xti')) && existsSync(join(dir, '_Config', 'PLC', 'Plc2.xti')));
    assert.match(ts, /\t<Mappings>\n\t\t<MappingInfo Identifier="\{00000000-0000-0000-0000-0000000000A1\}" Id="#x02030010"\/>\n\t\t<MappingInfo Identifier="\{00000000-0000-0000-0000-0000000000A2\}" Id="#x02030020"\/>\n\t<\/Mappings>/);
    assert.ok(!ts.includes('TIPC^'));
    assert.deepEqual(await links(), before);
    assert.equal((await planSaveAllIndependent(tsproj, read)).created.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a MappingInfo stays in NC.xti when every axis link owner moves', async () => {
  const dir = ncProject();
  try {
    const nc = join(dir, '_Config', 'NC', 'NC.xti');
    writeFileSync(nc, NC_XTI.replace('\t<Mappings>\n', '\t<Mappings>\n\t\t<MappingInfo Identifier="{00000000-0000-0000-0000-0000000000A1}" Id="#x02030010"/>\n'));
    await writeSaveAllPlan(await planSaveAllIndependent(join(dir, 'Sys.tsproj'), read));
    const text = readFileSync(nc, 'utf8');
    assert.match(text, /\t<Mappings>\n\t\t<MappingInfo [^>]*\/>\n\t<\/Mappings>/);
    assert.ok(!text.includes('Axes^Axis'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: an NC file keeps its byte order mark', async () => {
  const dir = ncProject();
  try {
    const nc = join(dir, '_Config', 'NC', 'NC.xti');
    writeFileSync(nc, '﻿' + NC_XTI);
    await writeSaveAllPlan(await planSaveAllIndependent(join(dir, 'Sys.tsproj'), read));
    assert.ok(readFileSync(nc, 'utf8').startsWith('﻿<?xml'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a relative owner name with $ characters moves literally', async () => {
  const dir = ncProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(join(dir, '_Config', 'NC', 'NC.xti'), NC_XTI.replace('<OwnerA Name="Axes^Axis A">', () => '<OwnerA Name="Axes^Axis A^Sub$&amp;$1$$">'));
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    await writeSaveAllPlan(await planSaveAllIndependent(tsproj, read));
    assert.ok(readFileSync(join(dir, '_Config', 'NC', 'Axes', 'Axis A.xti'), 'utf8').includes('\t\t<OwnerA Name="Sub$&amp;$1$$">\n'));
    assert.deepEqual(await links(), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a nameless axis stays inline and is listed, the other axes move', async () => {
  const dir = ncProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(join(dir, '_Config', 'NC', 'NC.xti'), NC_XTI.replace('<Name>Axis A</Name>', '<Name></Name>'));
    const plan = await planSaveAllIndependent(tsproj, read);
    assert.deepEqual(plan.created.map(c => c.file), [join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti')]);
    assert.match(plan.skipped.join('\n'), /^Axis 2 in .*NC\.xti: it has no name$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a nameless PLC instance stays inline and is listed, the rest moves', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(join(dir, '_Config', 'PLC', 'Plc.xti'), PLC.replace('\t\t\t<Name>Plc Instance</Name>\n', ''));
    const plan = await planSaveAllIndependent(tsproj, read);
    assert.ok(!plan.created.some(c => c.file.includes('Instance')));
    assert.ok(plan.created.some(c => c.file.endsWith('Server@Host.xti')));
    assert.match(plan.skipped.join('\n'), /^PLC instance in .*Plc\.xti: it has no name$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a PLC project in the .tsproj whose instance cannot move stays there as a whole', async () => {
  const dir = plcProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(tsproj, PLC_TSPROJ.replace('\t\t\t\t\t<Name>Plc2 Instance</Name>\n', ''));
    const plan = await planSaveAllIndependent(tsproj, read);
    assert.deepEqual(plan.created, []);
    assert.deepEqual(plan.changed, []);
    assert.match(plan.skipped.join('\n'), /^PLC project Plc2: its instance cannot move \(it has no name\)$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a file changed after the plan was made stops the write before anything is written', async () => {
  const dir = ncProject();
  try {
    const nc = join(dir, '_Config', 'NC', 'NC.xti');
    const plan = await planSaveAllIndependent(join(dir, 'Sys.tsproj'), read);
    const edited = NC_XTI.replace('<Name>Axis C</Name>', '<Name>Axis C2</Name>');
    writeFileSync(nc, edited);
    await assert.rejects(writeSaveAllPlan(plan), /NC\.xti changed since the plan was made; run the command again\./);
    assert.equal(readFileSync(nc, 'utf8'), edited);
    assert.ok(!existsSync(join(dir, '_Config', 'NC', 'Axes')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a file created after the plan was made in the place of a new one stops the write', async () => {
  const dir = ncProject();
  try {
    const plan = await planSaveAllIndependent(join(dir, 'Sys.tsproj'), read);
    mkdirSync(join(dir, '_Config', 'NC', 'Axes'));
    writeFileSync(join(dir, '_Config', 'NC', 'Axes', 'Axis A.xti'), 'x');
    await assert.rejects(writeSaveAllPlan(plan), /Axis A\.xti changed since the plan was made/);
    assert.equal(readFileSync(join(dir, '_Config', 'NC', 'NC.xti'), 'utf8'), NC_XTI);
    assert.ok(!existsSync(join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a write leaves no temporary files behind', async () => {
  const dir = plcProject();
  try {
    await writeSaveAllPlan(await planSaveAllIndependent(join(dir, 'Sys.tsproj'), read));
    const all = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => e.name).sort();
    assert.deepEqual(all, ['Plc2 Instance.xti', 'Plc2.xti', 'Sys.tsproj']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: plans of several system projects that write or reference the same file conflict', async () => {
  const dir = plcProject();
  try {
    const a = join(dir, 'Sys.tsproj'), b = join(dir, 'Sys2.tsproj'), c = join(dir, 'Sys3.tsproj');
    writeFileSync(b, PLC_TSPROJ);
    writeFileSync(c, PLC_TSPROJ.replace(/\t\t\t<Project Name="Plc2"[\s\S]*?<\/Project>\n/, '\t\t\t<Project File="PLC2.xti"/>\n'));
    const [pa, pb, pc] = await Promise.all([a, b, c].map(t => planSaveAllIndependent(t, read)));
    const plc = join(dir, '_Config', 'PLC', 'Plc2.xti');
    assert.deepEqual(findPlanConflicts([pa]), []);
    assert.deepEqual(findPlanConflicts([pa, pc]), [`${plc}: created by ${a}, but ${c} references it`]);
    const both = findPlanConflicts([pa, pb]);
    assert.ok(both.includes(`${plc}: written by both ${a} and ${b}`));
    assert.ok(both.includes(`${join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti')}: written by both ${a} and ${b}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: an axis linked to a relative owner stays inline and is listed', async () => {
  const dir = ncProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    const nc = join(dir, '_Config', 'NC', 'NC.xti');
    writeFileSync(nc, NC_XTI.replace('<OwnerB Name="TIID^Device 4 (Inline)">\n\t\t\t\t<Link VarA="Enc^In" VarB="Inputs^A"/>', '<OwnerB Name="Axes^Axis B">\n\t\t\t\t<Link VarA="Enc^In" VarB="Enc^Out"/>'));
    const links = async () => (await readProject(tsproj, read)).links.map(l => `${l.left} <-> ${l.right}`).sort();
    const before = await links();
    assert.ok(before.includes('TINC^NcTask^Axes^Axis A^Enc^In <-> TINC^NcTask^Axes^Axis B^Enc^Out'));

    const plan = await planSaveAllIndependent(tsproj, read);
    assert.deepEqual(plan.created.map(c => c.file), [join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti')]);
    assert.match(plan.skipped.join('\n'), /^Axis A in .*NC\.xti: links to a relative owner \(Axes\^Axis B\), not supported$/m);
    await writeSaveAllPlan(plan);
    assert.ok(readFileSync(nc, 'utf8').includes('<OwnerA Name="Axes^Axis A">\n\t\t\t<OwnerB Name="Axes^Axis B">'));
    assert.deepEqual(await links(), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: data types referenced with spaces around GUID = are copied and kept', async () => {
  const dir = ncProject();
  try {
    const nc = join(dir, '_Config', 'NC', 'NC.xti');
    writeFileSync(nc, NC_XTI
      .replace('<Name>Axis B</Name>\n\t\t\t<Vars><Type GUID="{', '<Name>Axis B</Name>\n\t\t\t<Vars><Type GUID ="{')
      .replace('<Name>Axis C</Name>\n\t\t\t<Vars>', '<Name>Axis C</Name>\n\t\t\t<Vars><Type GUID = "{00000000-0000-0000-0000-0000000000E2}">ST_OnlyA</Type>'));
    await writeSaveAllPlan(await planSaveAllIndependent(join(dir, 'Sys.tsproj'), read));
    assert.ok(readFileSync(nc, 'utf8').includes('ST_OnlyA</Name>'), 'the inline axis still uses the type');
    assert.ok(readFileSync(join(dir, '_Config', 'NC', 'Axes', 'Axis B.xti'), 'utf8').includes('ST_Enc</Name>'), 'the moved axis takes the type along');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The layout the first version of save all wrote: the instance of Plc2 next to its project file in _Config/PLC.
const LEGACY_PLC2 = `<?xml version="1.0"?>
<TcSmItem TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CNestedPlcProjDef">
\t<Project Name="Plc2" AmsPort="852">
\t\t<Instance File="Plc2 Instance.xti"/>
\t</Project>
</TcSmItem>
`;
const legacyInstance = (variable: string) => `<?xml version="1.0"?>
<TcSmItem TcSmVersion="1.0" TcVersion="3.1.4024.66" ClassName="CTComPlcObjDef">
\t<Instance Id="#x08502000" TmcPath="Plc2.tmc">
\t\t<Name>__FILENAME__</Name>
\t</Instance>
\t<Mappings>
\t\t<OwnerA>
\t\t\t<OwnerB Name="TIID^Device 3 (OPC UA)^Server@Host^DeviceSet.Zone^DeviceSet.Zone.Flow">
\t\t\t\t<Link VarA="PlcTask Inputs^${variable}" VarB="Inputs^Value"/>
\t\t\t</OwnerB>
\t\t</OwnerA>
\t</Mappings>
</TcSmItem>
`;

test('links: a PLC instance next to its project file (old layout) is read with a warning', async () => {
  const dir = opcUaProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    writeFileSync(tsproj, OPCUA_TSPROJ.replace('<Project File="Plc.xti"/>', '<Project File="Plc2.xti"/>'));
    writeFileSync(join(dir, '_Config', 'PLC', 'Plc2.xti'), LEGACY_PLC2);
    writeFileSync(join(dir, '_Config', 'PLC', 'Plc2 Instance.xti'), legacyInstance('MAIN.rOld'));
    let s = await readProject(tsproj, read);
    assert.deepEqual(s.links.map(l => l.left), ['TIPC^Plc2^Plc2 Instance^PlcTask Inputs^MAIN.rOld']);
    assert.ok(s.warnings.includes(`PLC instance ${join('_Config', 'PLC', 'Plc2 Instance.xti')} found next to its project file; TwinCAT expects it in ${join('_Config', 'Plc2')}`), s.warnings.join('\n'));
    assert.ok(!s.warnings.some(w => w.startsWith('Referenced file not found')));

    mkdirSync(join(dir, '_Config', 'Plc2'));
    writeFileSync(join(dir, '_Config', 'Plc2', 'Plc2 Instance.xti'), legacyInstance('MAIN.rNew'));
    s = await readProject(tsproj, read);
    assert.deepEqual(s.links.map(l => l.left), ['TIPC^Plc2^Plc2 Instance^PlcTask Inputs^MAIN.rNew']);
    assert.ok(s.warnings.some(w => w.startsWith(`PLC instance ${join('_Config', 'PLC', 'Plc2 Instance.xti')} is ignored`)), s.warnings.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a file a missing reference names is not taken by another item', async () => {
  const dir = plcProject();
  try {
    const tsproj = join(dir, 'Sys.tsproj');
    rmSync(join(dir, '_Config', 'PLC', 'Plc2.xti'));
    writeFileSync(tsproj, PLC_TSPROJ.replace('\t\t<Plc>\n', '\t\t<Plc>\n\t\t\t<Project File="Plc2.xti"/>\n'));
    await assert.rejects(planSaveAllIndependent(tsproj, read), /Plc2\.xti is already referenced by another item\. Rename the PLC project first/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: several plans are all checked before any of them is written', async () => {
  const one = ncProject(), two = ncProject();
  try {
    const plans = [await planSaveAllIndependent(join(one, 'Sys.tsproj'), read), await planSaveAllIndependent(join(two, 'Sys.tsproj'), read)];
    writeFileSync(join(two, '_Config', 'NC', 'NC.xti'), NC_XTI.replace('<Name>Axis C</Name>', '<Name>Axis C2</Name>'));
    await assert.rejects(checkPlanUnchanged(plans[1]), /NC\.xti changed since the plan was made/);
    await checkPlanUnchanged(plans[0]);
    await assert.rejects(writeSaveAllPlans(plans), /NC\.xti changed since the plan was made/);
    assert.equal(readFileSync(join(one, '_Config', 'NC', 'NC.xti'), 'utf8'), NC_XTI);
    assert.ok(!existsSync(join(one, '_Config', 'NC', 'Axes')));
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test('save all: a project with nothing to save still protects the files it references from the batch', async () => {
  const dir = plcProject();
  try {
    const a = join(dir, 'Sys2.tsproj'), b = join(dir, 'Sys.tsproj');
    writeFileSync(a, PLC_TSPROJ.replace(/\t\t\t<Project Name="Plc2"[\s\S]*?<\/Project>\n/, '\t\t\t<Project File="Plc2.xti"/>\n'));
    const pa = await planSaveAllIndependent(a, read), pb = await planSaveAllIndependent(b, read);
    assert.equal(pa.created.length, 0);
    const batch = selectSaveAllBatch([pa, pb]);
    assert.deepEqual(batch.todo, [pb]);
    assert.ok(batch.conflicts.includes(`${join(dir, '_Config', 'PLC', 'Plc2.xti')}: created by ${b}, but ${a} references it`), batch.conflicts.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save all: a failed write names the projects already saved and removes the empty folders it created', async () => {
  const one = ncProject(), two = mkdtempSync(join(tmpdir(), 'iecode-indep-'));
  try {
    const good = await planSaveAllIndependent(join(one, 'Sys.tsproj'), read);
    writeFileSync(join(two, 'blocker'), 'x');
    const bad = { created: [{ file: join(two, 'New', 'Sub', 'a.xti'), text: 'a' }, { file: join(two, 'blocker', 'b.xti'), text: 'b' }],
      changed: [], replaced: [], skipped: [], warnings: [], expected: [], tsproj: join(two, 'Other.tsproj'), referenced: [] };
    await assert.rejects(writeSaveAllPlans([good, bad]), (e: Error) => {
      assert.match(e.message, /Nothing of .*Other\.tsproj was written\. Already saved: 1 system project \(.*Sys\.tsproj\)\.$/);
      return true;
    });
    assert.ok(existsSync(join(one, '_Config', 'NC', 'Axes', 'Axis A.xti')));
    assert.ok(!existsSync(join(two, 'New')), 'the folders the failed write created are gone');
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});
