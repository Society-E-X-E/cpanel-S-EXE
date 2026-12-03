import { createHmac, timingSafeEqual } from "crypto";

export function whatsappLinkUrl(link) {
  const message = `${link.prefilled_text} [${link.marker}]`;
  return `https://wa.me/${link.phone}?text=${encodeURIComponent(message)}`;
}

// "Misión Sonrisa" -> "MS"; "Navidad" -> "NAVI"; sin letras -> "AS".
export function markerPrefix(name) {
  const words = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  if (!words.length) return "AS";
  if (words.length === 1) return words[0].slice(0, 4);
  return words.slice(0, 4).map((word) => word[0]).join("");
}

export function formatMarker(prefix, sequence) {
  return `${prefix}-${String(sequence).padStart(2, "0")}`;
}

export function extractMarkers(message) {
  if (typeof message !== "string") return [];
  return [...message.matchAll(/\[([A-Z][A-Z0-9]{0,5}-[0-9A-Fa-f]{2,24})\]/g)].map((match) => match[1]);
}

export function validSignature(rawBody, header, secret) {
  if (!secret || typeof header !== "string" || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  const received = Buffer.from(header.slice(7));
  return expected.length === received.length && timingSafeEqual(expected, received);
}
