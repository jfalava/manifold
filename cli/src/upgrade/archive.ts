import { inflateRawSync } from "node:zlib";

interface ZipDirectory {
  entryCount: number;
  offset: number;
  end: number;
}

interface ZipEntry {
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localFileOffset: number;
  name: string;
  nextOffset: number;
}

const END_OF_DIRECTORY = 0x06_05_4b_50;
const CENTRAL_ENTRY = 0x02_01_4b_50;
const LOCAL_ENTRY = 0x04_03_4b_50;
const END_RECORD_SIZE = 22;
const MAX_COMMENT_SIZE = 0xff_ff;

const readUint16 = (view: DataView, offset: number): number => view.getUint16(offset, true);

const readUint32 = (view: DataView, offset: number): number => view.getUint32(offset, true);

const ensureRange = (offset: number, size: number, length: number, message: string): void => {
  if (offset < 0 || size < 0 || offset + size > length) {
    throw new Error(message);
  }
};

const findDirectory = (archive: Uint8Array, view: DataView): ZipDirectory => {
  if (archive.length < END_RECORD_SIZE) {
    throw new Error("Downloaded release is not a valid ZIP archive.");
  }

  const searchStart = Math.max(0, archive.length - END_RECORD_SIZE - MAX_COMMENT_SIZE);
  const lastRecordOffset = archive.length - END_RECORD_SIZE;
  let recordOffset = -1;

  for (let offset = lastRecordOffset; offset >= searchStart; offset -= 1) {
    if (readUint32(view, offset) === END_OF_DIRECTORY) {
      recordOffset = offset;
      break;
    }
  }

  if (recordOffset < 0) {
    throw new Error("Downloaded release is not a valid ZIP archive.");
  }

  const entryCount = readUint16(view, recordOffset + 10);
  const directorySize = readUint32(view, recordOffset + 12);
  const directoryOffset = readUint32(view, recordOffset + 16);
  const directoryEnd = directoryOffset + directorySize;
  ensureRange(
    directoryOffset,
    directorySize,
    archive.length,
    "Downloaded release has an invalid ZIP directory.",
  );

  return { entryCount, offset: directoryOffset, end: directoryEnd };
};

const readEntry = (archive: Uint8Array, view: DataView, offset: number): ZipEntry => {
  ensureRange(offset, 46, archive.length, "Downloaded release has an invalid ZIP entry.");

  if (readUint32(view, offset) !== CENTRAL_ENTRY) {
    throw new Error("Downloaded release has an invalid ZIP entry.");
  }

  const fileNameLength = readUint16(view, offset + 28);
  const extraFieldLength = readUint16(view, offset + 30);
  const commentLength = readUint16(view, offset + 32);
  const fileNameOffset = offset + 46;
  const nextOffset = fileNameOffset + fileNameLength + extraFieldLength + commentLength;
  ensureRange(
    fileNameOffset,
    fileNameLength + extraFieldLength + commentLength,
    archive.length,
    "Downloaded release has a truncated ZIP entry.",
  );

  return {
    compressionMethod: readUint16(view, offset + 10),
    compressedSize: readUint32(view, offset + 20),
    uncompressedSize: readUint32(view, offset + 24),
    localFileOffset: readUint32(view, offset + 42),
    name: new TextDecoder().decode(
      archive.subarray(fileNameOffset, fileNameOffset + fileNameLength),
    ),
    nextOffset,
  };
};

/** A release binary is about 100 MiB; anything declared larger is not one. */
const MAX_EXECUTABLE_BYTES = 512 * 1024 * 1024;

/** ZIP method 0 is stored, 8 is raw deflate; release archives use nothing else. */
const decompress = (method: number, compressed: Uint8Array, size: number): Uint8Array => {
  if (method === 0) {
    return compressed;
  }

  if (method === 8) {
    try {
      // Stop inflating at the declared size instead of filling memory first.
      return new Uint8Array(inflateRawSync(compressed, { maxOutputLength: Math.max(size, 1) }));
    } catch (error) {
      if (error instanceof RangeError) {
        throw new Error("Downloaded release executable size does not match its ZIP entry.", {
          cause: error,
        });
      }

      throw error;
    }
  }

  throw new Error(`Downloaded release uses unsupported ZIP compression method ${method}.`);
};

const extractEntry = (archive: Uint8Array, view: DataView, entry: ZipEntry): Uint8Array => {
  ensureRange(
    entry.localFileOffset,
    30,
    archive.length,
    "Downloaded release has an invalid executable entry.",
  );

  if (readUint32(view, entry.localFileOffset) !== LOCAL_ENTRY) {
    throw new Error("Downloaded release has an invalid executable entry.");
  }

  const fileNameLength = readUint16(view, entry.localFileOffset + 26);
  const extraFieldLength = readUint16(view, entry.localFileOffset + 28);
  const dataOffset = entry.localFileOffset + 30 + fileNameLength + extraFieldLength;
  ensureRange(
    dataOffset,
    entry.compressedSize,
    archive.length,
    "Downloaded release has a truncated executable entry.",
  );
  const compressed = archive.subarray(dataOffset, dataOffset + entry.compressedSize);

  if (entry.uncompressedSize > MAX_EXECUTABLE_BYTES) {
    throw new Error("Downloaded release executable is larger than any manifold release.");
  }

  const binary = decompress(entry.compressionMethod, compressed, entry.uncompressedSize);

  if (binary.byteLength !== entry.uncompressedSize) {
    throw new Error("Downloaded release executable size does not match its ZIP entry.");
  }

  return binary;
};

export const extractZipBinary = (archive: Uint8Array, expectedName: string): Uint8Array => {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const directory = findDirectory(archive, view);
  let offset = directory.offset;

  for (let index = 0; index < directory.entryCount && offset < directory.end; index += 1) {
    const entry = readEntry(archive, view, offset);

    if (entry.name === expectedName) {
      return extractEntry(archive, view, entry);
    }

    offset = entry.nextOffset;
  }

  throw new Error(`Downloaded release does not contain ${expectedName}.`);
};
