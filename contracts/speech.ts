import { messageParts } from "./links.ts";

export const speechSpeed = 1.25;

// Match playback boundaries on both sides so a visitor can only request
// complete fragments from the current reply, once and in order.
export function speechFragments(enqueue: (text: string) => void) {
  let buffer = "";
  return {
    add(chunk: string) {
      buffer += chunk;
      if (!buffer.trim()) return;
      // A chunk can end mid-domain, e.g. “https://github.” followed by “com”.
      // Keep degree abbreviations with the field that follows them.
      const sentenceEnd = /(?<!\b(?:Dr\.-Ing|M\.Sc|B\.Sc?))[.!?]\s/i;
      let boundary;
      while (
        (boundary = buffer.search(sentenceEnd)) !== -1 ||
        buffer.length > 300
      ) {
        const gap = buffer.lastIndexOf(" ", 300);
        const end =
          boundary < 0 || boundary >= 300
            ? gap > 0
              ? gap
              : 300
            : boundary + 1;
        const part = buffer.slice(0, end).trim();
        if (part) enqueue(part);
        buffer = buffer.slice(end).trimStart();
      }
    },
    finish() {
      if (buffer.trim()) enqueue(buffer.trim());
      buffer = "";
    },
  };
}

// Apply pronunciations only at playback, after matching the original fragment.
export function spokenText(text: string, rules: Record<string, string> = {}) {
  let result = messageParts(text)
    .map((part) => (typeof part === "string" ? part : part.label))
    .join("")
    .replace(/\bDr\.-Ing\.(?!\w)/gi, "Doctor of Engineering")
    .replace(/\bM\.Sc\.(?!\w)/gi, "Master of Science")
    .replace(/\bB\.Sc?\.(?!\w)/gi, "Bachelor of Science");
  for (const [word, sound] of Object.entries(rules)) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(
      new RegExp("\\b" + escaped + "\\b", "gi"),
      () => sound,
    );
  }
  return result;
}
