// SPDX-License-Identifier: AGPL-3.0-only
// The Claude Desktop extension bundle (.mcpb): a zip with manifest.json and the Acira bridge program (server/index.js). Claude Desktop runs it
// with its own Node runtime, so the person needs nothing installed. The bundle holds NO token and NO address: the bridge reads Acira's current
// port and this extension's token from Acira's discovery file (~/.acira/mcp.json), and tells the agent "Acira is not running - start it" when it
// is not. "Connect" in Acira creates the pairing named MCPB_CLIENT and puts its token in the discovery file before the bundle is offered.
// Why "node" and not "binary": Claude Desktop runs a node-type extension with the Node runtime it ships, so nothing has to be installed and no
// executable of Acira's is launched. The MCPB manifest documents a binary extension as a program INSIDE the bundle (entry_point and command are paths
// relative to it), so the installed AciraAgentic.exe cannot be named from a manifest in a way the format promises to honour. The JSON config entries (the
// Claude Desktop config file, Goose, Amazon Q, ...) have no such limit and launch `<AciraAgentic.exe> --acira-mcp-bridge` (config-writer.ts BRIDGE_FLAG).
// Zip: stored (no compression), CRC-32 from node:zlib; small enough that nothing more is needed.


// CRC-32 (IEEE), table driven: no dependency on a particular Node/Electron version.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export const MCPB_CLIENT = 'Claude Desktop (extension)'

export interface McpbOptions {
  /** The bridge program's source (acira-mcp-bridge.cjs). */
  bridgeSource: string
  version: string
}

export function mcpbManifest(version: string): Record<string, unknown> {
  return {
    manifest_version: '0.3',
    name: 'acira',
    display_name: 'Acira browser',
    version,
    description: 'Let Claude use your Acira browser. Every action still asks you in Acira under your own rules.',
    long_description: 'Connects Claude Desktop to the Acira browser running on this computer. Acira must be running. You give each session a time-limited permission (sites, read-only or actions) in Acira, and anything sensitive needs your approval there.',
    author: { name: 'Acira' },
    license: 'AGPL-3.0-only',
    server: {
      type: 'node',
      entry_point: 'server/index.js',
      mcp_config: { command: 'node', args: ['${__dirname}/server/index.js', '--client', MCPB_CLIENT], env: {} },
    },
    tools: [
      { name: 'tabs', description: 'List, open and switch tabs in Acira.' },
      { name: 'snapshot', description: 'Read the structure of a page.' },
      { name: 'act', description: 'Click, type and fill on a page (asks you in Acira).' },
      { name: 'acira_run_task', description: 'Hand a whole task to Acira.' },
    ],
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18.0.0' } },
  }
}

interface Entry {
  name: string
  data: Buffer
}

/** A minimal zip (method 0 = stored). Names are ASCII paths. */
export function zipStored(entries: Entry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  const dosTime = 0
  const dosDate = (2026 - 1980) << 9 | (1 << 5) | 1
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const crc = crc32(e.data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // utf-8 names
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(e.data.length, 18)
    local.writeUInt32LE(e.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, name, e.data)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt16LE(dosTime, 12)
    cd.writeUInt16LE(dosDate, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(e.data.length, 20)
    cd.writeUInt32LE(e.data.length, 24)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, name)
    offset += local.length + name.length + e.data.length
  }
  const cdBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cdBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cdBuf, end])
}

export function buildMcpb(o: McpbOptions): Buffer {
  return zipStored([
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(mcpbManifest(o.version), null, 2)}\n`, 'utf8') },
    { name: 'server/index.js', data: Buffer.from(o.bridgeSource, 'utf8') },
  ])
}

/** Reads a stored zip back (tests, and so the bundle can be checked without a zip tool). */
export function readStoredZip(buf: Buffer): Array<{ name: string; data: Buffer }> {
  const out: Array<{ name: string; data: Buffer }> = []
  let i = 0
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8)
    const crc = buf.readUInt32LE(i + 14)
    const size = buf.readUInt32LE(i + 18)
    const nameLen = buf.readUInt16LE(i + 26)
    const extraLen = buf.readUInt16LE(i + 28)
    const name = buf.toString('utf8', i + 30, i + 30 + nameLen)
    const start = i + 30 + nameLen + extraLen
    if (method !== 0) throw new Error('only stored entries are supported')
    const data = buf.subarray(start, start + size)
    if ((crc32(data) >>> 0) !== crc) throw new Error(`bad crc for ${name}`)
    out.push({ name, data })
    i = start + size
  }
  return out
}
