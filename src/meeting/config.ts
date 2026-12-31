export type MeetingConfig = {
  participantName: string;
  participantRole: string;
  agentBaseUrl: string;
  requestTimeoutMs: number;
  staticPortrait: boolean;
  links: { label: string; url: string }[];
  pronunciations: Record<string, string>;
  hosted: boolean;
};

export async function loadMeetingConfig(): Promise<MeetingConfig> {
  const response = await fetch("/meeting-config.json", {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Meeting configuration is unavailable.");

  const value: unknown = await response.json();
  if (!value || typeof value !== "object") {
    throw new Error("Expected a meeting configuration object.");
  }
  const config = value as Record<string, unknown>;
  if (
    typeof config.participantName !== "string" ||
    !config.participantName.trim() ||
    typeof config.participantRole !== "string" ||
    typeof config.agentBaseUrl !== "string" ||
    !config.agentBaseUrl.trim()
  ) {
    throw new Error("Invalid meeting configuration.");
  }

  const url = new URL(config.agentBaseUrl, window.location.origin);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Expected a base HTTP URL without credentials, a query, or a fragment.",
    );
  }
  const timeout = config.requestTimeoutMs ?? 15_000;
  if (
    typeof timeout !== "number" ||
    !Number.isInteger(timeout) ||
    timeout < 100 ||
    timeout > 60_000
  ) {
    throw new Error(
      "Expected a meeting timeout between 100 and 60,000 milliseconds.",
    );
  }

  return {
    participantName: config.participantName.trim(),
    participantRole: config.participantRole.trim(),
    agentBaseUrl: url.href,
    staticPortrait: config.staticPortrait === true,
    links: Array.isArray(config.links)
      ? config.links.filter(
          (link) =>
            typeof link?.label === "string" &&
            typeof link.url === "string" &&
            /^https:\/\//i.test(link.url),
        )
      : [],
    pronunciations: (config.pronunciations ?? {}) as Record<string, string>,
    hosted: config.speech === "managed",
    requestTimeoutMs: timeout,
  };
}
