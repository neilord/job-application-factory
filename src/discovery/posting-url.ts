import { isIP } from "node:net";
import { type BoardSpec, boardFromUrl } from "../registry/schema.js";

const matchesDomain = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

const aggregators =
  /(?:^|\.)(?:linkedin|indeed|glassdoor|ziprecruiter|monster|simplyhired|jobrapido|jooble|talent|adzuna|careerjet|jora|jobleads|theladders|jobgether|wellfound|stepstone|joblift|arbeitnow|remoteok|weworkremotely|remotive|otta|welcometothejungle|builtin|dice|jobsora|jobisjob|whatjobs|learn4good|foundit|themuse|jobstreet|seek|lensa|snagajob|jobs2careers|himalayas|flexjobs|jobspresso)\.(?:com(?:\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2}|net|org|jobs|work|io)$/u;
const feedDomains = [
  "ashbyhq.com",
  "greenhouse.io",
  "lever.co",
  "recruitee.com",
  "workable.com",
  "teamtailor.com",
  "jobs.personio.de",
  "jobs.personio.com",
];

export function canonicalJobUrl(value: string, base?: URL): URL | null {
  const url = URL.parse(value, base);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return null;
  url.hostname = url.hostname.replace(/\.$/u, "");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|(?:gh_src|lever-source|fbclid|gclid|trk)$)/iu.test(key)) {
      url.searchParams.delete(key);
    } else if (key.toLowerCase() === "src") {
      for (const value of url.searchParams.getAll(key))
        if (/^linkedin$/iu.test(value)) url.searchParams.delete(key, value);
    }
  }
  url.searchParams.sort();
  return url;
}

export function postingHost(url: URL) {
  if (
    url.protocol !== "https:" ||
    url.port ||
    isIP(url.hostname) ||
    !/\.[a-z][a-z\d-]*$/u.test(url.hostname) ||
    /\.(?:localhost|local|internal|lan|home|arpa|onion)$/u.test(url.hostname)
  )
    return "invalid_url";
  if (
    aggregators.test(url.hostname) ||
    matchesDomain(url.hostname, "lnkd.in") ||
    matchesDomain(url.hostname, "indeed.jobs") ||
    matchesDomain(url.hostname, "g.co") ||
    (matchesDomain(url.hostname, "google.com") &&
      !url.hostname.startsWith("careers.") &&
      !url.pathname.startsWith("/about/careers"))
  )
    return "aggregator";
  if (feedDomains.some((domain) => matchesDomain(url.hostname, domain)))
    return "feed_host";
  return "posting";
}

export function postingBoard(url: URL): Omit<BoardSpec, "company"> | null {
  const detected = boardFromUrl(url.href);
  if (detected) return detected;
  const host = url.hostname;
  const [first, second, third] = url.pathname.split("/").filter(Boolean);
  if (host === "jobs.ashbyhq.com" && first)
    return { ats: "ashby", slug: first };
  if (
    host === "api.ashbyhq.com" &&
    first === "posting-api" &&
    second === "job-board" &&
    third
  )
    return { ats: "ashby", slug: third };
  if (matchesDomain(host, "greenhouse.io")) {
    const slug =
      url.searchParams.get("for") ??
      (first === "v1" && second === "boards" ? third : first);
    if (slug && slug !== "embed") return { ats: "greenhouse", slug };
  }
  if (/^(?:jobs|api)(?:\.eu)?\.lever\.co$/u.test(host)) {
    const slug = first === "v0" && second === "postings" ? third : first;
    if (slug)
      return {
        ats: "lever",
        slug,
        region: host.includes(".eu.") ? "eu" : "global",
      };
  }
  const recruitee = /^([\w-]+)\.recruitee\.com$/u.exec(host)?.[1];
  if (recruitee && recruitee !== "www")
    return { ats: "recruitee", slug: recruitee };
  if (host === "apply.workable.com" && first) {
    if (first === "j") return null; // The short link carries a posting ID, not a board slug.
    if (first === "api") {
      const slug = /^\/api\/v1\/widget\/accounts\/([^/]+)/u.exec(
        url.pathname,
      )?.[1];
      return slug ? { ats: "workable", slug } : null;
    }
    return { ats: "workable", slug: first };
  }
  return null;
}

export function postingUrlKey(url: URL): string {
  return `${url.hostname.replace(/^www\./u, "")}${url.port ? `:${url.port}` : ""}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
}

/** Keys with a provider namespace for global IDs, or an employer/host scope otherwise. */
export function postingIdKeys(url: URL): string[] {
  const host = url.hostname;
  const path = url.pathname;
  const board = postingBoard(url);
  const greenhouse =
    url.searchParams.get("gh_jid") ??
    (board?.ats === "greenhouse"
      ? (url.searchParams.get("token") ?? /\/jobs\/(\d+)/u.exec(path)?.[1])
      : null);
  if (greenhouse && /^\d+$/u.test(greenhouse))
    return [`greenhouse:${greenhouse}`];
  const uuid =
    /(?:^|\/)([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?=\/|$)/iu.exec(
      path,
    )?.[1];
  if (uuid && (board?.ats === "ashby" || board?.ats === "lever"))
    return [`${board.ats}:${uuid.toLowerCase()}`];
  const workable =
    matchesDomain(host, "workable.com") &&
    /\/j\/([a-z\d]+)(?:\/|$)/iu.exec(path)?.[1];
  if (workable) return [`workable:${workable.toLowerCase()}`];
  const workdayTenant = /^([\w-]+)\.wd\d+\.myworkdayjobs\.com$/u.exec(
    host,
  )?.[1];
  const workdayId = workdayTenant && /_([\w-]+?)\/?$/u.exec(path)?.[1];
  if (workdayId) return [`workday:${workdayTenant}:${workdayId.toLowerCase()}`];
  if (matchesDomain(host, "smartrecruiters.com")) {
    const id = /^\/([^/]+)\/(\d+)(?:-|\/|$)/u.exec(path)?.[2];
    if (id) return [`smartrecruiters:${id}`];
  }
  const join =
    matchesDomain(host, "join.com") &&
    /^\/companies\/[^/]+\/(\d+)(?:-|\/|$)/u.exec(path)?.[1];
  if (join) return [`join:${join}`];
  return [];
}

export function conflictingPostingIds(
  left: string[],
  right: string[],
): boolean {
  const namespace = (key: string) => key.slice(0, key.indexOf(":"));
  return left.some((key) => {
    const comparable = right.filter(
      (other) => namespace(other) === namespace(key),
    );
    return (
      comparable.length > 0 && !left.some((other) => comparable.includes(other))
    );
  });
}
