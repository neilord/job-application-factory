interface Rule {
  allow: boolean;
  path: string;
}

export function robotsPolicy(source: string, url: URL, agent: string) {
  const groups: { agents: string[]; rules: Rule[]; delay: number }[] = [];
  let group = { agents: [] as string[], rules: [] as Rule[], delay: 0 };
  let hasDirectives = false;
  for (const line of source.split(/\r?\n/u)) {
    const [, name, value] =
      line.replace(/#.*/u, "").match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/u) ?? [];
    switch (name?.toLowerCase()) {
      case "user-agent":
        if (hasDirectives) {
          groups.push(group);
          group = { agents: [], rules: [], delay: 0 };
          hasDirectives = false;
        }
        if (value) group.agents.push(value.toLowerCase());
        break;
      case "allow":
      case "disallow":
        hasDirectives = true;
        if (value?.startsWith("/"))
          group.rules.push({
            allow: name?.toLowerCase() === "allow",
            path: value,
          });
        break;
      case "crawl-delay":
        hasDirectives = true;
        if (value && /^\d+(?:\.\d+)?$/u.test(value))
          group.delay = Number(value) * 1000;
        break;
    }
  }
  groups.push(group);
  const specific = groups.filter(({ agents }) =>
    agents.includes(agent.toLowerCase()),
  );
  const selected = specific.length
    ? specific
    : groups.filter(({ agents }) => agents.includes("*"));
  let longest = -1;
  let allowed = true;
  let delay = 0;
  const target = normalizePath(url.pathname + url.search);
  for (const group of selected) {
    delay = Math.max(delay, group.delay);
    for (const { allow, path } of group.rules) {
      const normalized = normalizePath(path);
      const length = Buffer.byteLength(normalized.replace(/[*$]/gu, ""));
      if (length < longest || !matchPath(target, normalized)) continue;
      if (length > longest || allow) allowed = allow;
      longest = length;
    }
  }
  return { allowed, delay };
}

function normalizePath(value: string): string {
  return encodeURI(value).replace(/%25([a-f\d]{2})/giu, (_, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[a-z\d._~-]$/iu.test(char) ? char : `%${hex.toUpperCase()}`;
  });
}

function matchPath(target: string, pattern: string): boolean {
  const anchored = pattern.endsWith("$");
  const [prefix = "", ...parts] = (
    anchored ? pattern.slice(0, -1) : pattern
  ).split(/\*+/u);
  if (!target.startsWith(prefix)) return false;
  if (!parts.length) return !anchored || target === prefix;
  const suffix = anchored ? (parts.pop() ?? "") : "";
  if (!target.endsWith(suffix)) return false;
  const middle = target.slice(prefix.length, target.length - suffix.length);
  if (prefix.length + suffix.length > target.length) return false;
  let start = 0;
  for (const part of parts) {
    const found = middle.indexOf(part, start);
    if (found === -1) return false;
    start = found + part.length;
  }
  return true;
}
