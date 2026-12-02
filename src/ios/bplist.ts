// Apple's binary property list, the format Safari's Web Inspector speaks on the wire. Only what
// those messages use: dictionaries, arrays, strings, data, integers, reals and booleans.

/** A value a property list can hold. */
export type Plist = string | number | boolean | Buffer | null | Plist[] | { [key: string]: Plist };

const isAscii = (text: string) => /^[\x00-\x7f]*$/.test(text);

/** A marker byte with a length; lengths of 15 and more follow as an integer object. */
function sized(type: number, length: number): Buffer {
  if (length < 15) return Buffer.from([type | length]);
  return Buffer.concat([Buffer.from([type | 15]), integer(length)]);
}

function integer(value: number): Buffer {
  if (value >= 0 && value < 0x100) return Buffer.from([0x10, value]);
  if (value >= 0 && value < 0x10000) {
    const out = Buffer.alloc(3);
    out[0] = 0x11;
    out.writeUInt16BE(value, 1);
    return out;
  }
  if (value >= 0 && value < 0x100000000) {
    const out = Buffer.alloc(5);
    out[0] = 0x12;
    out.writeUInt32BE(value, 1);
    return out;
  }
  const out = Buffer.alloc(9);
  out[0] = 0x13;
  out.writeBigInt64BE(BigInt(value), 1);
  return out;
}

/** Writes a value as a binary property list. */
export function encode(root: Plist): Buffer {
  // Every value becomes one numbered object; containers refer to their members by number.
  const objects: { value: Plist; refs: number[] }[] = [];
  const add = (value: Plist): number => {
    const index = objects.length;
    const entry = { value, refs: [] as number[] };
    objects.push(entry);
    if (Array.isArray(value)) entry.refs = value.map(add);
    else if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
      const keys = Object.keys(value);
      entry.refs = [...keys.map(add), ...keys.map((key) => add(value[key]!))];
    }
    return index;
  };
  add(root);

  const refSize = objects.length < 0x100 ? 1 : objects.length < 0x10000 ? 2 : 4;
  const ref = (index: number) => {
    const out = Buffer.alloc(refSize);
    out.writeUIntBE(index, 0, refSize);
    return out;
  };
  const body = objects.map(({ value, refs }): Buffer => {
    if (value === null) return Buffer.from([0x00]);
    if (typeof value === 'boolean') return Buffer.from([value ? 0x09 : 0x08]);
    if (typeof value === 'number') {
      if (Number.isInteger(value)) return integer(value);
      const out = Buffer.alloc(9);
      out[0] = 0x23;
      out.writeDoubleBE(value, 1);
      return out;
    }
    if (typeof value === 'string') {
      if (isAscii(value)) return Buffer.concat([sized(0x50, value.length), Buffer.from(value, 'latin1')]);
      const utf16 = Buffer.from(value, 'utf16le').swap16();
      return Buffer.concat([sized(0x60, value.length), utf16]);
    }
    if (Buffer.isBuffer(value)) return Buffer.concat([sized(0x40, value.length), value]);
    if (Array.isArray(value)) return Buffer.concat([sized(0xa0, refs.length), ...refs.map(ref)]);
    return Buffer.concat([sized(0xd0, refs.length / 2), ...refs.map(ref)]);
  });

  const offsets: number[] = [];
  let position = 8;
  for (const part of body) {
    offsets.push(position);
    position += part.length;
  }
  const offsetSize = position < 0x100 ? 1 : position < 0x10000 ? 2 : 4;
  const table = Buffer.alloc(offsets.length * offsetSize);
  offsets.forEach((offset, i) => table.writeUIntBE(offset, i * offsetSize, offsetSize));
  const trailer = Buffer.alloc(32);
  trailer[6] = offsetSize;
  trailer[7] = refSize;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(0n, 16);
  trailer.writeBigUInt64BE(BigInt(position), 24);
  return Buffer.concat([Buffer.from('bplist00'), ...body, table, trailer]);
}

/** Reads a binary property list. */
export function decode(data: Buffer): Plist {
  if (data.subarray(0, 8).toString('latin1') !== 'bplist00')
    throw new Error('playwright-touch: not a binary property list.');
  const trailer = data.subarray(data.length - 32);
  const offsetSize = trailer[6]!;
  const refSize = trailer[7]!;
  const top = Number(trailer.readBigUInt64BE(16));
  const tableAt = Number(trailer.readBigUInt64BE(24));
  const offsetOf = (index: number) => data.readUIntBE(tableAt + index * offsetSize, offsetSize);

  const read = (index: number): Plist => {
    let at = offsetOf(index);
    const marker = data[at++]!;
    const type = marker & 0xf0;
    let length = marker & 0x0f;
    const number = (bytes: number): number => {
      const value = bytes === 8 ? Number(data.readBigInt64BE(at)) : data.readUIntBE(at, bytes);
      at += bytes;
      return value;
    };
    if (type === 0x00) return marker === 0x09 ? true : marker === 0x08 ? false : null;
    if (type === 0x10) return number(1 << length);
    if (type === 0x20) return length === 2 ? data.readFloatBE(at) : data.readDoubleBE(at);
    if (type === 0x30) return data.readDoubleBE(at);
    if (type === 0x80) return number(length + 1);
    if (length === 15) {
      const width = 1 << (data[at++]! & 0x0f);
      length = number(width);
    }
    if (type === 0x40) return Buffer.from(data.subarray(at, at + length));
    if (type === 0x50) return data.subarray(at, at + length).toString('latin1');
    if (type === 0x60)
      return Buffer.from(data.subarray(at, at + length * 2))
        .swap16()
        .toString('utf16le');
    const refs = (count: number) => Array.from({ length: count }, (_, i) => data.readUIntBE(at + i * refSize, refSize));
    if (type === 0xa0) return refs(length).map(read);
    if (type === 0xd0) {
      const all = refs(length * 2);
      const out: { [key: string]: Plist } = {};
      for (let i = 0; i < length; i++) out[String(read(all[i]!))] = read(all[length + i]!);
      return out;
    }
    throw new Error(`playwright-touch: unknown property list object 0x${marker.toString(16)}.`);
  };
  return read(top);
}
