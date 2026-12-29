import { describe, expect, it } from "vitest";
import { isPublicImportAddress } from "../src/config/remote-download.js";
import { assertSafeRemoteMediaUrl } from "../src/config/security.js";

describe("remote import address boundary", () => {
  it("rejects private, special-purpose, multicast and IPv6 addresses", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "100.64.0.1", "169.254.169.254", "172.31.0.1", "192.168.1.1", "198.18.1.1", "224.0.0.1", "255.255.255.255", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fe80::1", "2001:4860:4860::8888"]) expect(isPublicImportAddress(address), address).toBe(false);
    expect(isPublicImportAddress("8.8.8.8")).toBe(true);
  });
  it("normalizes noncanonical IPv4 before rejecting localhost", () => {
    for (const url of ["http://2130706433/a.mp4", "http://0x7f000001/a.mp4", "http://127.1/a.mp4", "https://user:password@example.com/a.mp4"]) expect(() => assertSafeRemoteMediaUrl(url)).toThrow();
  });
});
