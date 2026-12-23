import { isIP } from "node:net";

type Cidr4 = [number, number];

const v4 = (a: number, b: number, c: number, d: number) => ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;

// Everything that is not globally routable unicast (RFC 6890 and friends).
const BLOCKED_V4: Cidr4[] = [
  [v4(0, 0, 0, 0), 8],
  [v4(10, 0, 0, 0), 8],
  [v4(100, 64, 0, 0), 10],
  [v4(127, 0, 0, 0), 8],
  [v4(169, 254, 0, 0), 16],
  [v4(172, 16, 0, 0), 12],
  [v4(192, 0, 0, 0), 24],
  [v4(192, 0, 2, 0), 24],
  [v4(192, 88, 99, 0), 24],
  [v4(192, 168, 0, 0), 16],
  [v4(198, 18, 0, 0), 15],
  [v4(198, 51, 100, 0), 24],
  [v4(203, 0, 113, 0), 24],
  [v4(224, 0, 0, 0), 4],
  [v4(240, 0, 0, 0), 4],
];

export function parseIPv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n >>> 0;
}

// Returns the eight 16-bit groups, or null. Accepts an embedded dotted IPv4 tail and a %zone suffix.
export function parseIPv6(input: string): number[] | null {
  let ip = input.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const dotted = ip.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const tail = parseIPv4(dotted[2]);
    if (tail === null) return null;
    ip = `${dotted[1]}${(tail >>> 16).toString(16)}:${(tail & 0xffff).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s ? s.split(":") : []);
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function isPublicV4(n: number) {
  return !BLOCKED_V4.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));
}

const embeddedV4 = (g: number[], at: number) => ((g[at] << 16) | g[at + 1]) >>> 0;

function isPublicV6(g: number[]) {
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // IPv4-mapped (::ffff:a.b.c.d) and SIIT-translated (::ffff:0:a.b.c.d) addresses reach the IPv4 host.
  if (zeros(0, 5) && g[5] === 0xffff) return isPublicV4(embeddedV4(g, 6));
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return isPublicV4(embeddedV4(g, 6));
  // NAT64 well-known prefix 64:ff9b::/96.
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return isPublicV4(embeddedV4(g, 6));
  // 6to4 2002::/16 tunnels to the embedded IPv4 address.
  if (g[0] === 0x2002) return isPublicV4(embeddedV4(g, 1));
  // Only global unicast 2000::/3 is routable; that excludes ::, ::1, IPv4-compatible, fc00::/7, fe80::/10 and ff00::/8.
  if ((g[0] & 0xe000) !== 0x2000) return false;
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return false; // documentation
  if (g[0] === 0x2001 && g[1] < 0x200) return false; // IETF protocol assignments
  return true;
}

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip.replace(/^\[|\]$/g, "").split("%")[0]);
  if (family === 4) {
    const n = parseIPv4(ip);
    return n !== null && isPublicV4(n);
  }
  if (family === 6) {
    const g = parseIPv6(ip);
    return g !== null && isPublicV6(g);
  }
  return false;
}
