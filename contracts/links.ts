type Link = { href: string; label: string };

// Parse only web links. Everything else stays plain text, including HTML.
export function messageParts(text: string) {
  const parts: (string | Link)[] = [];
  const pattern =
    /\[([^[\]\n]+)\]\((https?:\/\/[^\s<>()]+)\)|\bhttps?:\/\/[^\s<>"“”]+/gi;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const [raw, label, destination] = match;
    let href = destination ?? raw.replace(/[.,!?;:'’\]。，！？；、]+$/u, "");
    // Preserve balanced parentheses in paths such as Wikipedia article names.
    if (!destination && href.endsWith(")")) {
      let extra = href.split(")").length - href.split("(").length;
      while (extra-- > 0 && href.endsWith(")")) href = href.slice(0, -1);
    }
    if (!URL.canParse(href)) continue;
    const url = new URL(href);
    if (url.username || url.password) continue;
    if (match.index > start) parts.push(text.slice(start, match.index));
    parts.push({
      href,
      label: label?.trim() || url.host.replace(/^www\./, ""),
    });
    start = match.index + (destination ? raw.length : href.length);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}
