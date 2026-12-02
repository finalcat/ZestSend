const localDomainSuffixes = new Set([
  "arpa", "corp", "example", "home", "internal", "invalid", "lan", "local", "localhost", "localdomain", "onion", "test",
]);

function isPublicIpv4(hostname: string): boolean {
  const [first, second, third] = hostname.split(".").map(Number);
  return first > 0 && first < 224 && first !== 10 && first !== 127
    && !(first === 100 && second >= 64 && second < 128)
    && !(first === 169 && second === 254)
    && !(first === 172 && second >= 16 && second < 32)
    && !(first === 192 && (second === 168 || (second === 0 && (third === 0 || third === 2)) || (second === 88 && third === 99)))
    && !(first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100)))
    && !(first === 203 && second === 0 && third === 113);
}

function isPublicIpv6(hostname: string): boolean {
  const [first, second] = hostname.slice(1, -1).split(":").map((part) => Number.parseInt(part || "0", 16));
  return first >= 0x2000 && first < 0x4000 && first !== 0x2002
    && !(first === 0x3fff && second < 0x1000)
    && !(first === 0x2001 && (second < 0x0200 || second === 0x0db8));
}

export function normalizeCanvasEmbedUrl(value: string): string | null {
  const input = value.trim();
  if (input.length > 2048 || !/^https:\/\//i.test(input) || /[\s<>\\\u0000-\u001f\u007f]/u.test(input)) return null;
  const authority = input.slice(8).split(/[/?#]/, 1)[0];
  if (!authority || authority.includes("@")) return null;

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" || url.username || url.password) return null;
  const hostname = url.hostname.replace(/\.$/, "");
  if (hostname.startsWith("[")) return isPublicIpv6(hostname) ? url.href : null;
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) return isPublicIpv4(hostname) ? url.href : null;

  const labels = hostname.split(".");
  const suffix = labels.at(-1) ?? "";
  if (labels.length < 2 || localDomainSuffixes.has(suffix) || !/^[a-z]/.test(suffix)) return null;
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return url.href;
}
