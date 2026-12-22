import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

/** Every file in a zip, one after the other, without unpacking it to disk: Street Manager's months hold a million small ones. */
export function* filesInZip(path: string): Generator<Buffer> {
  const fd = openSync(path, 'r');
  try {
    const read = (at: number, length: number): Buffer => {
      const into = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const got = readSync(fd, into, done, length - done, at + done);
        if (got === 0) throw new Error(`${path} ends too early`);
        done += got;
      }
      return into;
    };
    const { size } = fstatSync(fd);
    const tailAt = Math.max(0, size - 66_000);
    const tail = read(tailAt, size - tailAt);
    const end = tail.lastIndexOf(Buffer.from('PK\x05\x06'));
    if (end < 0) throw new Error(`${path} is no zip, or not all of it`);
    let count = tail.readUInt16LE(end + 10);
    let length = tail.readUInt32LE(end + 12);
    let start = tail.readUInt32LE(end + 16);
    if (count === 0xffff || start === 0xffffffff || length === 0xffffffff) {
      // Zip64: more than 65,535 files, or more than 4 GB.
      const record = read(Number(tail.readBigUInt64LE(end - 20 + 8)), 56);
      count = Number(record.readBigUInt64LE(32));
      length = Number(record.readBigUInt64LE(40));
      start = Number(record.readBigUInt64LE(48));
    }
    const index = read(start, length);
    // The files lie in the order of the index, so a window over the zip saves a read for each.
    let window: { at: number; bytes: Buffer } = { at: 0, bytes: Buffer.alloc(0) };
    const bytes = (at: number, wanted: number): Buffer => {
      if (at < window.at || at + wanted > window.at + window.bytes.length) window = { at, bytes: read(at, Math.min(Math.max(wanted, 1 << 23), size - at)) };
      return window.bytes.subarray(at - window.at, at - window.at + wanted);
    };
    for (let at = 0, i = 0; i < count; i++) {
      const method = index.readUInt16LE(at + 10);
      const packed = index.readUInt32LE(at + 20);
      const [name, extra, comment] = [28, 30, 32].map(field => index.readUInt16LE(at + field)) as [number, number, number];
      const offset = index.readUInt32LE(at + 42);
      if (packed === 0xffffffff || offset === 0xffffffff) throw new Error(`${path} has a file past 4 GB, which this cannot read`);
      at += 46 + name + extra + comment;
      const head = bytes(offset, 30);
      const body = bytes(offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), packed);
      if (packed === 0) continue; // a folder
      if (method !== 0 && method !== 8) throw new Error(`${path} is packed in an unknown way (${method})`);
      yield method === 8 ? inflateRawSync(body) : Buffer.from(body);
    }
  } finally {
    closeSync(fd);
  }
}
