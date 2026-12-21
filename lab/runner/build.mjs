import { inflateRawSync } from "node:zlib";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// APKs are ZIPs. Use the central directory because signed APK entries can have data descriptors.
export function nativeLab(apk) {
  const end = apk.lastIndexOf(Buffer.from("504b0506","hex"));
  if (end < 0) throw Error("Missing APK central directory");
  let pos = apk.readUInt32LE(end+16), dex = 0;
  for (let i = 0; i < apk.readUInt16LE(end+10); i++) {
    if (apk.readUInt32LE(pos) !== 0x02014b50) throw Error("Invalid APK entry");
    const len = apk.readUInt16LE(pos+28);
    const name = apk.toString("utf8",pos+46,pos+46+len);
    if (/^classes\d*\.dex$/.test(name)) {
      dex++;
      const offset = apk.readUInt32LE(pos+42);
      const start = offset+30+apk.readUInt16LE(offset+26)+apk.readUInt16LE(offset+28);
      const data = apk.subarray(start,start+apk.readUInt32LE(pos+20));
      const method = apk.readUInt16LE(pos+10);
      if (![0,8].includes(method)) throw Error("Unsupported DEX compression");
      if ((method ? inflateRawSync(data) : data).includes("127.0.0.1:8787")) return true;
    }
    pos += 46+len+apk.readUInt16LE(pos+30)+apk.readUInt16LE(pos+32);
  }
  if (!dex) throw Error("Missing DEX");
  return false;
}

export function assertRelease(apk, dist) {
  if (nativeLab(readFileSync(apk))) throw Error("Lab URL in release DEX");
  const scripts = readdirSync(dist,{recursive:true}).filter(f=>f.endsWith(".js"));
  if (!scripts.length) throw Error("Missing release JS");
  for (const script of scripts)
    if (readFileSync(join(dist,script)).includes("127.0.0.1:8787")) throw Error("Lab URL in " + script);
}
