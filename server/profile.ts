import { readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { parse } from "yaml";

export function loadProfile(
  directory = process.env.PROFILE_DIR ?? "examples/alex",
) {
  if (!directory.trim()) throw Error("Empty PROFILE_DIR");
  const root = realpathSync(directory);
  const data = parse(readFileSync(resolve(root, "profile.yaml"), "utf8"), {
    maxAliasCount: 0,
  });
  function required(value: unknown): string {
    if (typeof value !== "string" || !value.trim())
      throw Error("Missing profile field");
    return value.trim();
  }
  function asset(value: unknown, pattern: RegExp) {
    const name = required(value);
    const file = realpathSync(resolve(root, name));
    if (
      !file.startsWith(root + sep) ||
      !pattern.test(name) ||
      !pattern.test(file.slice(root.length + 1))
    )
      throw Error("Invalid profile asset");
    return file;
  }
  const links: { label: string; url: string }[] = (data.links ?? []).map(
    (link: Record<string, unknown>) => {
      const url = new URL(required(link.url));
      if (url.protocol !== "https:" || url.username || url.password)
        throw Error("Invalid profile link");
      return { label: required(link.label), url: url.href };
    },
  );
  const pronunciations: Record<string, string> = Object.fromEntries(
    Object.entries(data.pronunciations ?? {}).map(([word, sound]) => [
      required(word),
      required(sound),
    ]),
  );
  const type = data.avatar?.type ?? "builtin";
  if (!["custom", "builtin", "portrait"].includes(type))
    throw Error("Invalid avatar type");
  const portrait =
    type === "builtin"
      ? undefined
      : asset(data.avatar.portrait, /^[\w.-]+\.(?:png|webp|jpe?g)$/i);
  const renderer =
    type === "custom"
      ? asset(data.avatar.entry, /^avatar\/[\w.-]+\.[jt]s$/)
      : undefined;
  return {
    root,
    portrait,
    renderer,
    greeting: required(data.greeting),
    meeting: {
      participantName: required(data.name),
      participantRole: required(data.role),
      links,
      pronunciations,
      staticPortrait: type === "portrait",
    },
  };
}
