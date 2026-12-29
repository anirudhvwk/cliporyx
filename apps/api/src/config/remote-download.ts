import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import fs from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { assertSafeRemoteMediaUrl } from "./security.js";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(address, prefix, "ipv4");

export function isPublicImportAddress(address: string): boolean {
  // IPv6 imports deliberately unsupported until separately qualified (including mapped IPv4).
  return net.isIPv4(address) && !blocked.check(address, "ipv4");
}

export async function downloadPublicVideo(rawUrl: string, destination: string): Promise<void> {
  const url = assertSafeRemoteMediaUrl(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIPv6(host)) throw new Error("IPv6 URL imports are not supported in this alpha.");
  const addresses = net.isIPv4(host) ? [host] : await dns.resolve4(host);
  if (!addresses.length || !addresses.every(isPublicImportAddress)) throw new Error("Non-public DNS address blocked.");
  const pinned = addresses[0]!;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  const limit = 500 * 1024 * 1024;
  try {
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).get(url, {
        agent: false,
        signal: controller.signal,
        // Keep original Host/SNI and TLS validation, but never resolve again at connect time.
        lookup: (_hostname, _options, callback) => callback(null, pinned, 4),
      }, resolve);
      request.on("error", reject);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error("Remote server must return 200 directly; redirects are not supported.");
    }
    const type = response.headers["content-type"] || "";
    if (!(type.startsWith("video/") || type.startsWith("application/octet-stream")) || Number(response.headers["content-length"] || 0) > limit) {
      response.destroy();
      throw new Error("Unsupported media type or file exceeds 500 MiB.");
    }
    let size = 0;
    const bounded = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      callback(size > limit ? new Error("Remote media exceeds 500 MiB.") : null, chunk);
    } });
    await pipeline(response, bounded, fs.createWriteStream(destination, { flags: "wx" }), { signal: controller.signal });
    if (!size) throw new Error("Remote media was empty.");
  } finally {
    clearTimeout(timer);
  }
}
