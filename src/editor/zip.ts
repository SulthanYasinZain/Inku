const encoder = new TextEncoder()

export type StoredZipEntry = {
  name: string
  data: string | Uint8Array
}

let crcTable: Uint32Array | undefined

function getCrcTable() {
  if (crcTable) return crcTable
  const table = new Uint32Array(256)
  for (let index = 0; index < table.length; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
    table[index] = value >>> 0
  }
  crcTable = table
  return table
}

export function crc32(data: Uint8Array) {
  const table = getCrcTable()
  let crc = 0xffffffff
  for (const byte of data) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()))
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  const time = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1)
  return {
    time,
    date: ((year - 1980) << 9) | (month << 5) | day,
  }
}

class ByteWriter {
  private readonly view: DataView

  constructor(private readonly bytes: Uint8Array<ArrayBuffer>) {
    this.view = new DataView(bytes.buffer)
  }

  offset = 0

  u16(value: number) {
    this.view.setUint16(this.offset, value, true)
    this.offset += 2
  }

  u32(value: number) {
    this.view.setUint32(this.offset, value, true)
    this.offset += 4
  }

  raw(value: Uint8Array) {
    this.bytes.set(value, this.offset)
    this.offset += value.byteLength
  }

  finish() {
    return this.bytes
  }
}

/** Build a valid stored (uncompressed) ZIP archive with deterministic ordering. */
export function createStoredZip(entries: readonly StoredZipEntry[], modified = new Date()): Uint8Array<ArrayBuffer> {
  if (entries.length > 0xffff) throw new RangeError('Too many ZIP entries')
  const stamp = dosDateTime(modified)
  const prepared = entries.map((entry) => {
    const name = encoder.encode(entry.name)
    if (!name.length || name.length > 0xffff || name.includes(0)) throw new RangeError('Invalid ZIP entry name')
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data
    if (data.byteLength > 0xffffffff) throw new RangeError('ZIP entry is too large')
    return {
      name,
      data,
      flags: name.some((byte) => byte > 0x7f) ? 0x0800 : 0,
      crc: crc32(data),
      offset: 0,
    }
  })
  let localSize = 0
  let centralSize = 0
  for (const entry of prepared) {
    entry.offset = localSize
    if (localSize + 30 + entry.name.length + entry.data.byteLength > 0xffffffff) throw new RangeError('ZIP archive is too large')
    localSize += 30 + entry.name.length + entry.data.byteLength
    centralSize += 46 + entry.name.length
  }
  const total = localSize + centralSize + 22
  if (!Number.isSafeInteger(total) || total > 0xffffffff) throw new RangeError('ZIP archive is too large')

  const writer = new ByteWriter(new Uint8Array(total))
  for (const entry of prepared) {
    writer.u32(0x04034b50)
    writer.u16(20)
    writer.u16(entry.flags)
    writer.u16(0)
    writer.u16(stamp.time)
    writer.u16(stamp.date)
    writer.u32(entry.crc)
    writer.u32(entry.data.byteLength)
    writer.u32(entry.data.byteLength)
    writer.u16(entry.name.length)
    writer.u16(0)
    writer.raw(entry.name)
    writer.raw(entry.data)
  }
  const centralOffset = writer.offset
  for (const entry of prepared) {
    writer.u32(0x02014b50)
    writer.u16(20)
    writer.u16(20)
    writer.u16(entry.flags)
    writer.u16(0)
    writer.u16(stamp.time)
    writer.u16(stamp.date)
    writer.u32(entry.crc)
    writer.u32(entry.data.byteLength)
    writer.u32(entry.data.byteLength)
    writer.u16(entry.name.length)
    writer.u16(0)
    writer.u16(0)
    writer.u16(0)
    writer.u16(0)
    writer.u32(0)
    writer.u32(entry.offset)
    writer.raw(entry.name)
  }
  writer.u32(0x06054b50)
  writer.u16(0)
  writer.u16(0)
  writer.u16(prepared.length)
  writer.u16(prepared.length)
  writer.u32(centralSize)
  writer.u32(centralOffset)
  writer.u16(0)
  return writer.finish()
}
