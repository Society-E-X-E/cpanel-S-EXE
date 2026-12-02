export function whatsappLinkUrl(link) {
  const message = `${link.prefilled_text} [${link.marker}]`;
  return `https://wa.me/${link.phone}?text=${encodeURIComponent(message)}`;
}
