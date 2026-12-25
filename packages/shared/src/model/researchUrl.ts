export const MAX_PUBLIC_RESEARCH_URL_CHARS = 2048;

export type PublicResearchUrlValidationResult =
  | {
      readonly ok: true;
      readonly url: string;
      readonly hostname: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

const FORBIDDEN_HOSTNAMES: ReadonlySet<string> = new Set([
  "localhost",
  "metadata",
  "metadata.goog",
  "metadata.google.internal",
  "metadata.azure.internal",
  "metadata.tencentyun.com",
  "instance-data",
  "instance-data.ec2.internal",
]);

const FORBIDDEN_HOST_SUFFIXES: readonly string[] = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
];

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseDottedIpv4(host: string): readonly [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) {
      return null;
    }
    octets.push(num);
  }
  return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0];
}

function isPrivateOrReservedIpv4(a: number, b: number, c: number, d: number): boolean {
  // 0.0.0.0/8 ("this" network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (RFC 6598 CGNAT + Alibaba Cloud metadata 100.100.100.200)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local + AWS/GCP/Azure cloud IMDS 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 (RFC 1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved & broadcast 255.255.255.255)
  if (a >= 224) return true;
  // Explicit broadcast check kept for clarity (covered by a >= 224)
  return a === 255 && b === 255 && c === 255 && d === 255;
}

function parseIpv6Groups(rawInner: string): readonly number[] | null {
  if (rawInner.length === 0 || rawInner.includes("%")) {
    return null;
  }

  let working = rawInner.toLowerCase();
  let ipv4TailGroups: number[] | null = null;
  if (working.includes(".")) {
    const lastColon = working.lastIndexOf(":");
    if (lastColon === -1) {
      return null;
    }
    const tail = parseDottedIpv4(working.slice(lastColon + 1));
    if (tail === null) {
      return null;
    }
    ipv4TailGroups = [(tail[0] << 8) | tail[1], (tail[2] << 8) | tail[3]];
    working = working.slice(0, lastColon);
  }

  const targetCount = ipv4TailGroups ? 6 : 8;
  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegmentList = (segment: string): number[] | null => {
    if (segment.length === 0) {
      return [];
    }
    const parts = segment.split(":");
    const parsed: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      parsed.push(Number.parseInt(part, 16));
    }
    return parsed;
  };

  let groups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSegmentList(doubleColonParts[0] ?? "");
    const right = parseSegmentList(doubleColonParts[1] ?? "");
    if (!left || !right) {
      return null;
    }
    const missing = targetCount - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const parsed = parseSegmentList(working);
    if (!parsed || parsed.length !== targetCount) {
      return null;
    }
    groups = parsed;
  }

  if (ipv4TailGroups) {
    groups = [...groups, ...ipv4TailGroups];
  }
  return groups.length === 8 ? groups : null;
}

function isPrivateOrReservedIpv6(groups: readonly number[]): boolean {
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && (g7 === 0 || g7 === 1)) {
      return true;
    }
    // Deprecated IPv4-compatible ::/96 -> inspect embedded IPv4
    if (isPrivateOrReservedIpv4((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff)) {
      return true;
    }
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1 / ::ffff:169.254.169.254)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateOrReservedIpv4((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff);
  }

  // ::ffff:0:0:0/96 (IPv4-translated)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateOrReservedIpv4((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateOrReservedIpv4((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff);
  }

  // 2002::/16 (6to4 embeds IPv4 in groups[1] and groups[2])
  if (g0 === 0x2002) {
    return isPrivateOrReservedIpv4((g1 >> 8) & 0xff, g1 & 0xff, (g2 >> 8) & 0xff, g2 & 0xff);
  }

  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }

  // 2001:db8::/32 (documentation)
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return true;
  }

  // fc00::/7 (Unique Local Addresses, including AWS fd00:ec2::254)
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-local) and fec0::/10 (deprecated site-local)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

/**
 * Pure, client- & edge-reusable preflight validator for public web research URLs (`fetch_url` /
 * research adapters). Rejects non-http(s) schemes, control characters, embedded credentials,
 * non-standard ports, localhost/single-label/local/internal domains, cloud metadata endpoints,
 * and private/loopback/link-local IPv4 & IPv6 addresses (including IPv4-mapped IPv6).
 */
export function validatePublicResearchUrl(rawUrl: string): PublicResearchUrlValidationResult {
  if (typeof rawUrl !== "string") {
    return { ok: false, error: "URL must be a string." };
  }
  if (hasControlCharacters(rawUrl)) {
    return { ok: false, error: "URL must not contain control characters." };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "URL must not be empty." };
  }
  if (trimmed.length > MAX_PUBLIC_RESEARCH_URL_CHARS) {
    return {
      ok: false,
      error: `URL exceeds maximum length of ${MAX_PUBLIC_RESEARCH_URL_CHARS} characters.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: `Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`,
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, error: "URLs with embedded credentials are not allowed." };
  }

  if (parsed.port !== "" && parsed.port !== "80" && parsed.port !== "443") {
    return {
      ok: false,
      error: `Port "${parsed.port}" is not allowed. Only default ports (80/443) are permitted.`,
    };
  }

  if (parsed.href.length > MAX_PUBLIC_RESEARCH_URL_CHARS || hasControlCharacters(parsed.href)) {
    return { ok: false, error: "Normalized URL failed length or character safety checks." };
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (rawHost.length === 0) {
    return { ok: false, error: "URL must include a hostname." };
  }

  // Bracketed IPv6 literal
  if (rawHost.startsWith("[") && rawHost.endsWith("]")) {
    const groups = parseIpv6Groups(rawHost.slice(1, -1));
    if (groups === null) {
      return { ok: false, error: "Malformed IPv6 address." };
    }
    if (isPrivateOrReservedIpv6(groups)) {
      return {
        ok: false,
        error: "Private, loopback, link-local, or reserved IPv6 addresses are not allowed.",
      };
    }
    return { ok: true, url: parsed.href, hostname: rawHost };
  }

  // Reject consecutive trailing dots or empty labels before normalizing single trailing FQDN dot.
  if (rawHost.endsWith("..")) {
    return { ok: false, error: "Invalid hostname." };
  }
  const normalizedHost = rawHost.endsWith(".") ? rawHost.slice(0, -1) : rawHost;
  if (normalizedHost.length === 0) {
    return { ok: false, error: "URL must include a hostname." };
  }

  // Check dotted IPv4 literal (WHATWG URL already canonicalizes hex/octal/integer IPv4 forms)
  const ipv4 = parseDottedIpv4(normalizedHost);
  if (ipv4 !== null) {
    if (isPrivateOrReservedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3])) {
      return {
        ok: false,
        error: "Private, loopback, link-local, or reserved IPv4 addresses are not allowed.",
      };
    }
    return { ok: true, url: parsed.href, hostname: normalizedHost };
  }

  // Reject explicit local / cloud metadata hostnames
  if (FORBIDDEN_HOSTNAMES.has(normalizedHost)) {
    return { ok: false, error: `Hostname "${normalizedHost}" is not allowed.` };
  }

  // Reject single-label hostnames (no dot) and empty labels
  if (!normalizedHost.includes(".")) {
    return { ok: false, error: `Single-label hostname "${normalizedHost}" is not allowed.` };
  }
  const labels = normalizedHost.split(".");
  if (labels.some((label) => label.length === 0)) {
    return { ok: false, error: "Hostname contains an empty label." };
  }

  // Reject private/local/internal TLD suffixes
  for (const suffix of FORBIDDEN_HOST_SUFFIXES) {
    if (normalizedHost.endsWith(suffix)) {
      return { ok: false, error: `Hostnames ending in "${suffix}" are not allowed.` };
    }
  }

  return { ok: true, url: parsed.href, hostname: normalizedHost };
}
