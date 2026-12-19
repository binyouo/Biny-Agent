/**
 * 二进制 plist（bplist00）的只读解析，用于读取 macOS 系统数据里的内嵌记录。
 * 输入来自其他应用，偏移、长度和嵌套都按不可信处理：越界、过深或循环引用一律抛错。
 */
const maxDepth = 64;
const maxObjects = 100_000;
/** 同一个对象可以被多处引用；限制展开总量，避免小文件展开成巨大结构。 */
const maxVisits = 200_000;
/** plist 日期从 2001-01-01 起算，单位秒。 */
const appleEpochSeconds = 978_307_200;

export function parseBinaryPlist(input: Uint8Array): unknown {
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (data.length < 40 || data.toString("latin1", 0, 8) !== "bplist00") throw new Error("Not a binary plist.");
  const trailer = data.length - 32;
  const offsetSize = data.readUInt8(trailer + 6);
  const refSize = data.readUInt8(trailer + 7);
  const count = safeNumber(data.readBigUInt64BE(trailer + 8));
  const root = safeNumber(data.readBigUInt64BE(trailer + 16));
  const table = safeNumber(data.readBigUInt64BE(trailer + 24));
  if (offsetSize < 1 || offsetSize > 6 || refSize < 1 || refSize > 6 || count > maxObjects || root >= count || table + count * offsetSize > trailer) {
    throw new Error("Invalid binary plist trailer.");
  }
  let visits = 0;

  const read = (index: number, depth: number): unknown => {
    if (index >= count || depth > maxDepth || (visits += 1) > maxVisits) throw new Error("Invalid binary plist structure.");
    const offset = data.readUIntBE(table + index * offsetSize, offsetSize);
    const marker = data.readUInt8(offset);
    const kind = marker >> 4;
    const info = marker & 0x0f;
    if (kind === 0x0) return info === 0x8 ? false : info === 0x9 ? true : null;
    if (kind === 0x1) return integer(offset + 1, 2 ** info);
    if (kind === 0x2) return info === 2 ? data.readFloatBE(offset + 1) : data.readDoubleBE(offset + 1);
    if (kind === 0x3) return new Date((data.readDoubleBE(offset + 1) + appleEpochSeconds) * 1000);
    if (kind === 0x8) return integer(offset + 1, info + 1);
    // 其余类型带长度：低四位为 15 时，长度写在后面的整数对象里。
    let length = info;
    let start = offset + 1;
    if (info === 0x0f) {
      const size = 2 ** (data.readUInt8(start) & 0x0f);
      length = integer(start + 1, size);
      start += 1 + size;
    }
    const slice = (bytes: number): Buffer => {
      if (bytes < 0 || start + bytes > trailer) throw new Error("Binary plist object is out of range.");
      return data.subarray(start, start + bytes);
    };
    if (kind === 0x4) return slice(length);
    if (kind === 0x5) return slice(length).toString("latin1");
    if (kind === 0x6) return Buffer.from(slice(length * 2)).swap16().toString("utf16le");
    const reference = (position: number): number => data.readUIntBE(start + position * refSize, refSize);
    if (kind === 0xa || kind === 0xc) {
      slice(length * refSize);
      return Array.from({ length }, (_, position) => read(reference(position), depth + 1));
    }
    if (kind === 0xd) {
      slice(length * refSize * 2);
      return Object.fromEntries(Array.from({ length }, (_, position) => [String(read(reference(position), depth + 1)), read(reference(length + position), depth + 1)]));
    }
    throw new Error(`Unsupported binary plist object type ${kind}.`);
  };

  const integer = (offset: number, size: number): number => {
    if (size === 16) return Number(data.readBigInt64BE(offset + 8));
    if (size === 8) return Number(data.readBigInt64BE(offset));
    if (size > 6) throw new Error("Unsupported binary plist integer.");
    return data.readUIntBE(offset, size);
  };

  return read(root, 0);
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid binary plist trailer.");
  return Number(value);
}
