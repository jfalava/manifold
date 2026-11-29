import { deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * Minimal ZIP container for Paperback `.pas5` archives — a plain zip of
 * deflate-compressed JSON entity files (shape verified against a real
 * device export).
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let i = 0; i < 256; i++) {
    let c = i;

    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }

    table[i] = c >>> 0;
  }

  return table;
})();

const crc32 = (data: Uint8Array): number => {
  let crc = 0xff_ff_ff_ff;

  for (const byte of data) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

/** Builds a zip archive from UTF-8 text entries, in insertion order. */
export const buildZip = (entries: Record<string, string>): Buffer => {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, "utf8");
    const raw = Buffer.from(content, "utf8");
    const deflated = deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04_03_4b_50, 0); // signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x08_00, 6); // flags: UTF-8 names
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x21, 12); // mod date (2000-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localChunks.push(local, nameBytes, deflated);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02_01_4b_50, 0);
    dir.writeUInt16LE(20, 4); // version made by
    dir.writeUInt16LE(20, 6); // version needed
    dir.writeUInt16LE(0x08_00, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0x21, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(deflated.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt16LE(0, 30); // extra length
    dir.writeUInt16LE(0, 32); // comment length
    dir.writeUInt16LE(0, 34); // disk number
    dir.writeUInt16LE(0, 36); // internal attrs
    dir.writeUInt32LE(0, 38); // external attrs
    dir.writeUInt32LE(offset, 42);
    centralChunks.push(dir, nameBytes);

    offset += 30 + nameBytes.length + deflated.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const count = Object.keys(entries).length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06_05_4b_50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
};

const findEocd = (buf: Buffer): number => {
  const min = Math.max(0, buf.length - 22 - 65_536);

  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06_05_4b_50) {
      return i;
    }
  }

  throw new Error("Not a zip archive (no end-of-central-directory record)");
};

/** No entity file of a real backup comes near this; a larger entry is a corrupt or hostile archive. */
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

/** Reads past the end throw a bare RangeError; name the archive problem instead. */
const requireRange = (buf: Buffer, start: number, length: number, what: string): void => {
  if (start + length > buf.length) {
    throw new Error(`Corrupt zip archive: ${what} runs past the end of the file`);
  }
};

/** Zip entry name → UTF-8 text contents. */
export interface ZipTextEntries {
  [name: string]: string;
}

/** Extracts all entries of a zip archive as UTF-8 text keyed by name. */
export const readZipText = (buf: Buffer): ZipTextEntries => {
  const eocd = findEocd(buf);
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  const out: ZipTextEntries = {};

  for (let i = 0; i < count; i++) {
    requireRange(buf, ptr, 46, `central directory entry ${i}`);

    if (buf.readUInt32LE(ptr) !== 0x02_01_4b_50) {
      throw new Error(`Corrupt central directory at entry ${i}`);
    }

    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");

    if (method === 0 || method === 8) {
      requireRange(buf, localOffset, 30, `the header of ${name}`);

      if (buf.readUInt32LE(localOffset) !== 0x04_03_4b_50) {
        throw new Error(`Corrupt zip archive: no local header for ${name}`);
      }

      const localNameLen = buf.readUInt16LE(localOffset + 26);
      const localExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      requireRange(buf, dataStart, compressedSize, `the data of ${name}`);

      if (compressedSize > MAX_ENTRY_BYTES) {
        throw new Error(`Zip entry ${name} is larger than ${MAX_ENTRY_BYTES} bytes`);
      }

      const data = buf.subarray(dataStart, dataStart + compressedSize);

      out[name] =
        method === 0
          ? data.toString("utf8")
          : inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES }).toString("utf8");
    }

    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return out;
};
