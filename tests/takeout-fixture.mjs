import { crc32, deflateRawSync } from "node:zlib";

export function zip(records, method = 8) {
  const local = [], directory = [];
  let offset = 0;
  for (const [name, body] of Object.entries(records)) {
    const path = Buffer.from("Takeout/YouTube and YouTube Music/history/" + name);
    const data = Buffer.from(body);
    const packed = method === 8 ? deflateRawSync(data) : data;
    const file = Buffer.alloc(30);
    file.writeUInt32LE(0x04034b50);
    file.writeUInt16LE(method, 8);
    file.writeUInt32LE(crc32(data), 14);
    file.writeUInt32LE(packed.length, 18);
    file.writeUInt32LE(data.length, 22);
    file.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    file.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    local.push(file, path, packed);
    directory.push(entry, path);
    offset += file.length + path.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return new File([...local, ...directory, end], "takeout.zip");
}
