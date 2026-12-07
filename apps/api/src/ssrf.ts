export type SsrfValidationResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string };

interface Ipv4Cidr {
  readonly base: number;
  readonly prefix: number;
}

function ipv4FromOctets(a: number, b: number, c: number, d: number): number {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((c & 0xff) << 8) | (d & 0xff)) >>> 0;
}

const BLOCKED_IPV4_CIDRS: readonly Ipv4Cidr[] = [
  { base: ipv4FromOctets(0, 0, 0, 0), prefix: 8 }, // 0.0.0.0/8 unspecified
  { base: ipv4FromOctets(10, 0, 0, 0), prefix: 8 }, // 10.0.0.0/8 private
  { base: ipv4FromOctets(100, 64, 0, 0), prefix: 10 }, // 100.64.0.0/10 CGNAT
  { base: ipv4FromOctets(127, 0, 0, 0), prefix: 8 }, // 127.0.0.0/8 loopback
  { base: ipv4FromOctets(169, 254, 0, 0), prefix: 16 }, // 169.254.0.0/16 link-local & cloud metadata
  { base: ipv4FromOctets(172, 16, 0, 0), prefix: 12 }, // 172.16.0.0/12 private
  { base: ipv4FromOctets(192, 0, 0, 0), prefix: 24 }, // 192.0.0.0/24 IETF protocol assignments
  { base: ipv4FromOctets(192, 0, 2, 0), prefix: 24 }, // 192.0.2.0/24 TEST-NET-1
  { base: ipv4FromOctets(192, 88, 99, 0), prefix: 24 }, // 192.88.99.0/24 6to4 relay anycast
  { base: ipv4FromOctets(192, 168, 0, 0), prefix: 16 }, // 192.168.0.0/16 private
  { base: ipv4FromOctets(198, 18, 0, 0), prefix: 15 }, // 198.18.0.0/15 benchmarking
  { base: ipv4FromOctets(198, 51, 100, 0), prefix: 24 }, // 198.51.100.0/24 TEST-NET-2
  { base: ipv4FromOctets(203, 0, 113, 0), prefix: 24 }, // 203.0.113.0/24 TEST-NET-3
  { base: ipv4FromOctets(224, 0, 0, 0), prefix: 4 }, // 224.0.0.0/4 multicast
  { base: ipv4FromOctets(240, 0, 0, 0), prefix: 4 }, // 240.0.0.0/4 reserved & broadcast
];

function ipv4InCidr(ip: number, cidr: Ipv4Cidr): boolean {
  const mask = cidr.prefix === 0 ? 0 : (~0 << (32 - cidr.prefix)) >>> 0;
  return (ip & mask) >>> 0 === (cidr.base & mask) >>> 0;
}

export function isBlockedIpv4(ip: number): boolean {
  for (const cidr of BLOCKED_IPV4_CIDRS) {
    if (ipv4InCidr(ip, cidr)) {
      return true;
    }
  }
  return false;
}

function parseIpv4Part(part: string): number | null {
  if (part.length === 0) {
    return null;
  }
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^(?:0|[1-9][0-9]*)$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
}

/**
 * Parses standard dotted-quad AND obfuscated IPv4 literals (decimal integer, hex, octal,
 * shortened `127.1`, `127.0.1`, etc.) into an unsigned 32-bit integer.
 * Returns `null` if `host` is not an IPv4 numeric literal.
 */
export function parseIpv4Literal(host: string): number | null {
  const cleaned = host.endsWith(".") ? host.slice(0, -1) : host;
  if (cleaned.length === 0) {
    return null;
  }
  const parts = cleaned.split(".");
  if (parts.length < 1 || parts.length > 4) {
    return null;
  }

  const nums: number[] = [];
  for (const part of parts) {
    const parsed = parseIpv4Part(part);
    if (parsed === null) {
      return null;
    }
    nums.push(parsed);
  }

  if (nums.length === 1) {
    const n0 = nums[0] ?? -1;
    if (n0 < 0 || n0 > 0xffffffff) {
      return null;
    }
    return n0 >>> 0;
  }

  if (nums.length === 2) {
    const [a, b] = nums;
    if (a === undefined || b === undefined || a > 0xff || b > 0xffffff) {
      return null;
    }
    return ((a << 24) | b) >>> 0;
  }

  if (nums.length === 3) {
    const [a, b, c] = nums;
    if (
      a === undefined ||
      b === undefined ||
      c === undefined ||
      a > 0xff ||
      b > 0xff ||
      c > 0xffff
    ) {
      return null;
    }
    return ((a << 24) | (b << 16) | c) >>> 0;
  }

  const [a, b, c, d] = nums;
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined ||
    a > 0xff ||
    b > 0xff ||
    c > 0xff ||
    d > 0xff
  ) {
    return null;
  }
  return ipv4FromOctets(a, b, c, d);
}

function parseStrictDottedIpv4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return ipv4FromOctets(octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0);
}

/**
 * Full 128-bit IPv6 parser supporting `::` compression and embedded IPv4 tails
 * (e.g., `::ffff:127.0.0.1`, `::ffff:7f00:1`, `::127.0.0.1`, `64:ff9b::127.0.0.1`).
 */
export function parseIpv6ToBigInt(rawHost: string): bigint | null {
  let text = rawHost.trim().toLowerCase();
  if (text.startsWith("[") && text.endsWith("]")) {
    text = text.slice(1, -1);
  }
  if (text.length === 0 || text.includes("%")) {
    return null;
  }
  if (!text.includes(":")) {
    return null;
  }

  // Handle embedded IPv4 tail (must appear in the final group after the last ':')
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  let expandedText = text;
  if (tail.includes(".")) {
    const ipv4 = parseStrictDottedIpv4(tail);
    if (ipv4 === null) {
      return null;
    }
    const hi = ((ipv4 >>> 16) & 0xffff).toString(16);
    const lo = (ipv4 & 0xffff).toString(16);
    expandedText = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = expandedText.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroups = (segment: string): number[] | null => {
    if (segment.length === 0) {
      return [];
    }
    const rawGroups = segment.split(":");
    const out: number[] = [];
    for (const group of rawGroups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) {
        return null;
      }
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };

  let groups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0] ?? "");
    const right = parseGroups(doubleColonParts[1] ?? "");
    if (!left || !right) {
      return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const parsed = parseGroups(expandedText);
    if (parsed?.length !== 8) {
      return null;
    }
    groups = parsed;
  }

  let value = 0n;
  for (const group of groups) {
    value = (value << 16n) | BigInt(group);
  }
  return value;
}

export function isBlockedIpv6(ip: bigint): boolean {
  // ::/96 entire range (unspecified ::, loopback ::1, deprecated IPv4-compatible ::a.b.c.d)
  if (ip >> 32n === 0n) {
    return true;
  }
  // fc00::/7 Unique Local Address (ULA)
  if (ip >> 121n === 0x7en) {
    return true;
  }
  // fe80::/10 Link-Local
  if (ip >> 118n === 0x3fan) {
    return true;
  }
  // fec0::/10 Deprecated Site-Local
  if (ip >> 118n === 0x3fbn) {
    return true;
  }
  // ff00::/8 Multicast
  if (ip >> 120n === 0xffn) {
    return true;
  }
  // 100::/64 Discard-Only Address Block
  if (ip >> 64n === 0x0100000000000000n) {
    return true;
  }
  // 2001::/23 IETF protocol assignments (includes Teredo 2001::/32 & benchmarking 2001:2::/48)
  if (ip >> 105n === 0x100080n) {
    return true;
  }
  // 2001:db8::/32 Documentation
  if (ip >> 96n === 0x20010db8n) {
    return true;
  }
  // 2002::/16 6to4 (can embed arbitrary IPv4 private addresses)
  if (ip >> 112n === 0x2002n) {
    return true;
  }
  // 64:ff9b::/96 NAT64 well-known prefix
  if (ip >> 32n === 0x0064ff9b0000000000000000n) {
    return true;
  }
  // 64:ff9b:1::/48 NAT64 local-use prefix
  if (ip >> 80n === 0x0064ff9b0001n) {
    return true;
  }
  // ::ffff:0:0:0/96 IPv4-translated addresses
  if (ip >> 32n === 0xffff0000n) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (ip >> 32n === 0xffffn) {
    const embeddedV4 = Number(ip & 0xffffffffn) >>> 0;
    return isBlockedIpv4(embeddedV4);
  }
  return false;
}

interface RawAuthorityInfo {
  readonly authority: string;
  readonly host: string;
  readonly port: string | null;
  readonly hasAtSign: boolean;
}

function extractRawAuthority(rawUrl: string): RawAuthorityInfo | null {
  const schemeEnd = rawUrl.indexOf("://");
  if (schemeEnd === -1) {
    return null;
  }
  const afterScheme = rawUrl.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  const atIndex = authority.lastIndexOf("@");
  const hasAtSign = atIndex !== -1;
  const hostPort = hasAtSign ? authority.slice(atIndex + 1) : authority;
  if (hostPort.startsWith("[")) {
    const closeBracket = hostPort.indexOf("]");
    if (closeBracket === -1) {
      return { authority, host: hostPort, port: null, hasAtSign };
    }
    const host = hostPort.slice(0, closeBracket + 1);
    const rest = hostPort.slice(closeBracket + 1);
    const port = rest.startsWith(":") ? rest.slice(1) : null;
    return { authority, host, port, hasAtSign };
  }
  const colonIndex = hostPort.indexOf(":");
  if (colonIndex === -1) {
    return { authority, host: hostPort, port: null, hasAtSign };
  }
  return {
    authority,
    host: hostPort.slice(0, colonIndex),
    port: hostPort.slice(colonIndex + 1),
    hasAtSign,
  };
}

function isBlockedHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.+$/, "");
  if (host.length === 0) {
    return true;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.goog" ||
    host.endsWith(".metadata.goog") ||
    host === "metadata.google.internal"
  ) {
    return true;
  }
  // Reject single-label hostnames (e.g., metadata, intranet, redis)
  if (!host.includes(".")) {
    return true;
  }
  return false;
}

function hasInvalidDotLabels(host: string): boolean {
  return host.startsWith(".") || host.includes("..");
}

/**
 * Pure SSRF validator for `/api/proxy/stream`:
 * - Rejects control characters, userinfo (including empty `@`), and explicit port `0`.
 * - Allows ONLY `https:` URLs with valid non-empty DNS labels.
 * - Blocks localhost, `.localhost`, `.local`, `.internal`, `metadata.goog`, and single-label hostnames.
 * - Blocks all private, loopback, CGNAT, link-local, metadata, unspecified, multicast,
 *   and reserved IPv4/IPv6 ranges (including decimal/hex/octal/shortened IPv4 and
 *   IPv4-mapped/IPv4-translated/IPv4-compatible/Teredo/NAT64/6to4 IPv6 bypasses).
 */
export function validateProxyTargetUrl(rawUrl: string): SsrfValidationResult {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { ok: false, reason: "Target URL must be a non-empty string" };
  }

  // Reject ASCII control characters (C0 + DEL) before URL parsing strips or normalizes them.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional SSRF control-char defense
  if (/[\x00-\x1f\x7f]/.test(rawUrl)) {
    return { ok: false, reason: "Control characters in target URL are forbidden" };
  }

  const trimmedRaw = rawUrl.trim();
  if (!/^https:\/\/[^/\\]/i.test(trimmedRaw)) {
    return { ok: false, reason: "Only https:// target URLs are allowed" };
  }
  const rawAuthority = extractRawAuthority(trimmedRaw);
  if (rawAuthority?.hasAtSign) {
    return { ok: false, reason: "Credentials or userinfo in target URL are forbidden" };
  }
  if (
    rawAuthority?.port !== null &&
    rawAuthority?.port !== undefined &&
    /^0+$/.test(rawAuthority.port)
  ) {
    return { ok: false, reason: "Explicit port 0 is forbidden" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmedRaw);
  } catch {
    return { ok: false, reason: "Malformed target URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Only https:// target URLs are allowed" };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "Credentials in target URL are forbidden" };
  }

  if (parsed.port === "0") {
    return { ok: false, reason: "Explicit port 0 is forbidden" };
  }

  const rawAuthorityHost = rawAuthority?.host ?? null;
  const candidates = [parsed.hostname];
  if (rawAuthorityHost && rawAuthorityHost.toLowerCase() !== parsed.hostname.toLowerCase()) {
    candidates.push(rawAuthorityHost);
  }

  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      return { ok: false, reason: "Empty hostname" };
    }

    // Check IPv6 literal first
    if (trimmed.startsWith("[") || trimmed.includes(":")) {
      const ipv6 = parseIpv6ToBigInt(trimmed);
      if (ipv6 === null) {
        return { ok: false, reason: "Invalid or unsupported IPv6 address" };
      }
      if (isBlockedIpv6(ipv6)) {
        return { ok: false, reason: "Target IPv6 address is in a blocked range" };
      }
      continue;
    }

    // Explicitly reject empty labels (`..`), leading dots (`.example.com`), and consecutive trailing dots (`127.0.0.1..`).
    if (hasInvalidDotLabels(trimmed)) {
      return { ok: false, reason: "Invalid hostname syntax" };
    }

    // Check IPv4 literal (including decimal, hex, octal, shortened forms)
    const ipv4 = parseIpv4Literal(trimmed);
    if (ipv4 !== null) {
      if (isBlockedIpv4(ipv4)) {
        return { ok: false, reason: "Target IPv4 address is in a blocked range" };
      }
      continue;
    }

    // Check hostname blocklist
    if (isBlockedHostname(trimmed)) {
      return { ok: false, reason: "Target hostname is blocked by SSRF policy" };
    }
  }

  return { ok: true, url: parsed };
}
