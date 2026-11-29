import { decodeHTML } from "entities";
import { convert } from "html-to-text";
import { z } from "zod";
import {
  canonicalJobUrl,
  postingHost,
  postingIdKeys,
  postingUrlKey,
} from "../discovery/posting-url.js";
import { countryCode, countryName } from "../geography/countries.js";
import { normalizeCompany, normalizeIdentity } from "../store/identity.js";
import { manualJobSchema, type ScoutedPosting } from "../store/types.js";

type Fields = Record<string, unknown>;
const object = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [value];
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export function normalizePostingText(value: string): string {
  // Some careers sites encode the same value more than once.
  for (let pass = 0; pass < 4; pass++) {
    const decoded = decodeHTML(value);
    if (decoded === value) break;
    value = decoded;
  }
  return value.replace(/\s+/gu, " ").trim();
}

function postingMarkup(html: string, keepJsonLd = false): string {
  return html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>[\s\S]*?(?:<\/\1\s*>|$)/giu,
    (markup, tag: string | undefined, attrs: string | undefined) =>
      keepJsonLd &&
      tag?.toLowerCase() === "script" &&
      attributes(attrs ?? "").type?.toLowerCase() === "application/ld+json"
        ? markup
        : " ",
  );
}

const pageTextLimit = 24_000;
export function visiblePostingText(html: string): string {
  return convert(postingMarkup(html), {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({
        selector,
        options: { uppercase: false },
      })),
      ...[
        "head",
        "script",
        "style",
        "noscript",
        "nav",
        "footer",
        "img",
        "form",
        "[hidden]",
      ].map((selector) => ({ selector, format: "skip" })),
    ],
  })
    .trim()
    .slice(0, pageTextLimit);
}

function attributes(tag: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(
      tag.matchAll(
        /(?:^|\s)([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/gu,
      ),
      ([, name, quoted, single, bare]) => [
        name?.toLowerCase(),
        decodeHTML(quoted ?? single ?? bare ?? ""),
      ],
    ),
  );
}

/** Scan tag boundaries once, including when a page omits closing tags. */
function* pairedTags(html: string, name: "script" | "a" | "title") {
  const tokens = new RegExp(`<${name}\\b([^>]{0,4096})>|</${name}\\s*>`, "giu");
  let open: { attributes: string; end: number } | undefined;
  for (const match of html.matchAll(tokens)) {
    const attrs = match[1];
    if (attrs !== undefined) {
      if (!open || name === "a")
        open = { attributes: attrs, end: match.index + match[0].length };
    } else if (open) {
      yield { attrs: open.attributes, body: html.slice(open.end, match.index) };
      open = undefined;
    }
  }
}

function endDate(value: unknown): string | null {
  const date = text(value);
  if (!date) return null;
  if (z.iso.date().safeParse(date).success) return `${date}T23:59:59.999Z`;
  return isoDate(date);
}

function isoDate(value: unknown): string | null {
  const date = text(value);
  if (!date || !/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(date)) return null;
  if (!z.iso.date().safeParse(date.slice(0, 10)).success) return null;
  const ms = Date.parse(date);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function locationName(value: unknown): string | null {
  const named = text(value) ?? text(object(value).name);
  if (!named) return null;
  return (
    countryName(countryCode(named.toUpperCase()) ?? countryCode(named) ?? "") ??
    named
  );
}

function jobLocation(value: unknown): string | null {
  const place = object(value);
  const address = object(place.address ?? value);
  const parts = [
    text(address.addressLocality),
    text(address.addressRegion),
    locationName(address.addressCountry),
  ].filter(
    (part): part is string =>
      part !== null && !/^(?:unavailable|n\/a)$/iu.test(part),
  );
  return (
    [...new Set(parts)].join(", ") ||
    text(place.address) ||
    text(value) ||
    text(place.name)
  );
}

function bareRemote(location: string): boolean {
  return /^remote$/iu.test(location.trim());
}

function structuredLocation(posting: Fields, remote: boolean) {
  const places = list(posting.jobLocation).map(jobLocation);
  const applicant = list(posting.applicantLocationRequirements)
    .map(locationName)
    .filter((place): place is string => Boolean(place && !bareRemote(place)));
  // For remote listings the applicant geography takes precedence over the office.
  const locations = (remote && applicant.length ? applicant : places)
    .filter((place): place is string => Boolean(place && !bareRemote(place)))
    .map((place) => (remote ? `Remote, ${place}` : place));
  return [...new Set(locations)].join("; ") || null;
}

function jsonLdPostings(html: string): Fields[] {
  const jobs: Fields[] = [];
  for (const { attrs, body } of pairedTags(html, "script")) {
    if (
      attributes(attrs).type?.toLowerCase() !== "application/ld+json" ||
      !body
    )
      continue;
    let value: unknown;
    try {
      value = JSON.parse(body.trim());
    } catch {
      try {
        value = JSON.parse(decodeHTML(body.trim()));
      } catch {
        continue;
      }
    }
    const pending = list(value);
    while (pending.length) {
      const node = object(pending.pop());
      if (
        list(node["@type"]).some(
          (type) =>
            typeof type === "string" && /(?:^|[:/#])JobPosting$/u.test(type),
        )
      ) {
        jobs.push(node);
        continue;
      }
      for (const child of [...list(node["@graph"]), ...list(node.mainEntity)])
        if (child) pending.push(child);
    }
  }
  return jobs;
}

function sameSitePosting(value: unknown, fetched: URL): URL | null {
  const name = text(value);
  const url = name ? canonicalJobUrl(name, fetched) : null;
  if (!url || postingHost(url) !== "posting" || url.origin !== fetched.origin)
    return null;
  if (
    !url.search &&
    /^\/(?:careers?\/)?(?:careers?|jobs|search|search-jobs|open-positions|openings|apply|application|login|signin|sign-in)?\/?$/iu.test(
      url.pathname,
    )
  )
    return null;
  return url;
}

function canonicalLink(html: string, fetched: URL) {
  // Reject nested tag starts and cap attribute text, even for unclosed links.
  for (const [, tag] of html.matchAll(/<link(?=[\s/>])([^<>]{0,4096})>/giu)) {
    const { rel, href } = attributes(tag ?? "");
    if (rel?.toLowerCase().split(/\s+/u).includes("canonical")) {
      const url = sameSitePosting(href, fetched);
      if (url) return url;
    }
  }
  return null;
}

function applicationLink(html: string, fetched: URL): string | null {
  const links = new Set<string>();
  for (const { attrs, body } of pairedTags(html, "a")) {
    const { href, title, "aria-label": ariaLabel } = attributes(attrs);
    if (
      !href ||
      !/^(?:apply(?: now| for (?:this|the) (?:job|role|position))?|jetzt bewerben|postuler|solliciteer|aplicar)$/iu.test(
        decodeHTML(body.replace(/<[^>]*>/gu, " "))
          .replace(/\s+/gu, " ")
          .trim() ||
          ariaLabel?.trim() ||
          title?.trim() ||
          "",
      )
    )
      continue;
    // The claim can pin a job-specific same-site form. External portals
    // require independent verification before they receive candidate data.
    const url = sameSitePosting(href, fetched);
    if (url && url.href !== fetched.href) links.add(url.href);
  }
  return links.size === 1 ? ([...links][0] ?? null) : null;
}

function identityKeys(
  company: string,
  identifier: string | null,
  page: URL,
  canonical: URL,
) {
  return [
    ...new Set([
      ...[page, canonical].flatMap((url) => [
        `url:${postingUrlKey(url)}`,
        ...(url.pathname === page.pathname ? postingIdKeys(url) : []),
      ]),
      ...(identifier ? [structuredIdentifierKey(company, identifier)] : []),
    ]),
  ];
}

export function structuredIdentifierKey(company: string, identifier: string) {
  return `json-ld-identifier:${normalizeCompany(company)}:${normalizeIdentity(identifier)}`;
}

export function structuredTitleKey(title: string) {
  return `json-ld-title:${normalizeIdentity(normalizePostingText(title))}`;
}

function postingAlias(
  fetched: URL,
  declared: URL | null,
  applyUrl: string | null,
  identifier: string | null,
): URL {
  const fetchedIds = postingIdKeys(fetched);
  if (
    !declared ||
    (applyUrl &&
      postingUrlKey(declared) === postingUrlKey(new URL(applyUrl))) ||
    [...fetched.searchParams].some(
      ([name, value]) => !declared.searchParams.has(name, value),
    ) ||
    (fetchedIds.length &&
      !fetchedIds.some((key) => postingIdKeys(declared).includes(key))) ||
    ((identifier || fetchedIds.length) &&
      declared.pathname.replace(/\/+$/u, "") !==
        fetched.pathname.replace(/\/+$/u, ""))
  )
    return fetched;
  return declared;
}

type StructuredIdentity = {
  identifier: string | null;
  company: string | null;
  title: string | null;
};

export type PostingPage = { url: URL; html: string };
export type ExtractedPosting =
  | { state: "open"; posting: ScoutedPosting; extraction: "json_ld" }
  | {
      state: "open";
      posting: ScoutedPosting;
      extraction: "agent";
      deadlinePassed: boolean;
    }
  | { state: "expired"; identity: StructuredIdentity }
  | { state: "gone" }
  | { state: "not_posting" | "extraction_failed" };

export function readStructuredPosting(
  page: PostingPage,
  now = Date.now(),
): ExtractedPosting | null {
  const jobs = jsonLdPostings(postingMarkup(page.html, true));
  const html = postingMarkup(page.html);
  const canonical = canonicalLink(html, page.url);
  const target = jobs.filter((node) => {
    const url = sameSitePosting(node.url, page.url);
    return url && postingUrlKey(page.url) === postingUrlKey(url);
  });
  const job = (target.length ? target : jobs)[0];
  if (!job) return null;
  if (jobs.length > 1 && target.length !== 1) return { state: "not_posting" };
  const valid_through = endDate(job.validThrough);
  const expired = valid_through !== null && Date.parse(valid_through) < now;
  const company =
    list(job.hiringOrganization)
      .map((value) => text(object(value).name) ?? text(value))
      .map((value) => value && normalizePostingText(value))
      .find(Boolean) || null;
  const rawTitle = text(job.title ?? job.name);
  const title = rawTitle && normalizePostingText(rawTitle);
  const remote = list(job.jobLocationType).some(
    (value) => text(value)?.toUpperCase() === "TELECOMMUTE",
  );
  const rawIdentifier = object(job.identifier).value ?? job.identifier;
  const identifier =
    typeof rawIdentifier === "number" && Number.isSafeInteger(rawIdentifier)
      ? String(rawIdentifier)
      : text(rawIdentifier) && normalizePostingText(String(rawIdentifier));
  if (expired)
    return { state: "expired", identity: { identifier, company, title } };
  const apply_url = applicationLink(html, page.url);
  const alias = postingAlias(
    page.url,
    sameSitePosting(job.url, page.url) ?? canonical,
    apply_url,
    identifier,
  );
  const description = text(job.description);
  const parsed = manualJobSchema.safeParse({
    title,
    company,
    description:
      description &&
      visiblePostingText(
        !/<[a-z]/iu.test(description) && /&lt;[a-z]/iu.test(description)
          ? decodeHTML(description)
          : description,
      ),
    url: page.url.href,
    apply_url,
    location: structuredLocation(job, remote),
    work_mode: remote ? "remote" : null,
    posted_at: isoDate(job.datePosted),
  });
  if (!parsed.success || !company) return null;
  const posting = {
    ...parsed.data,
    valid_through,
    identity_keys: [
      ...identityKeys(company, identifier, page.url, alias),
      structuredTitleKey(parsed.data.title),
    ],
  };
  return { state: "open", posting, extraction: "json_ld" };
}

const fact = z.string().nullable();
export const pageExtractionSchema = z.strictObject({
  pages: z.array(
    z.strictObject({
      index: z.number(),
      status: z.enum(["open", "gone", "unknown"]),
      company: fact,
      title: fact,
      location: fact,
      work_mode: z.enum(["remote", "hybrid", "onsite"]).nullable(),
      date_posted: fact,
      valid_through: fact,
      posting_id: fact,
      description_start: fact,
      description_end: fact,
      closure_evidence: fact,
      valid_through_evidence: fact,
    }),
  ),
});

const wordCharacter = /[\p{L}\p{M}\p{N}]/u;

function containsPhrase(haystack: string, phrase: string): boolean {
  if (!phrase) return false;
  let start = haystack.indexOf(phrase);
  while (start !== -1) {
    if (
      !wordCharacter.test(haystack[start - 1] ?? "") &&
      !wordCharacter.test(haystack[start + phrase.length] ?? "")
    )
      return true;
    start = haystack.indexOf(phrase, start + phrase.length);
  }
  return false;
}

export function readAgentPosting(
  page: PostingPage,
  visible: string,
  result: z.output<typeof pageExtractionSchema>["pages"][number],
  now = Date.now(),
): ExtractedPosting {
  const { description_start, description_end, closure_evidence } = result;
  if (
    result.status === "gone" &&
    closure_evidence?.trim() &&
    visible.includes(closure_evidence.trim()) &&
    /(?:no longer (?:available|open|accepting applications)|(?:job|posting|position|vacancy|role|applications?) (?:has |have |is |are |was |were )?(?:been )?(?:closed|expired|filled)|(?:nicht mehr verfügbar|nicht mehr ausgeschrieben|bereits besetzt)|(?:offre (?:expirée|pourvue)|poste (?:pourvu|n’est plus disponible))|(?:vacature (?:gesloten|vervuld))|(?:oferta (?:caducada|cerrada|ya no está disponible)))/iu.test(
      closure_evidence,
    )
  )
    return { state: "gone" };
  if (
    result.status !== "open" ||
    !description_start?.trim() ||
    !description_end?.trim()
  )
    return { state: "not_posting" };
  const content = normalizePostingText(visible);
  const html = postingMarkup(page.html);
  const sources = [
    content,
    ...Array.from(pairedTags(html, "title"), ({ body }) =>
      normalizePostingText(body),
    ),
  ];
  const company = normalizePostingText(result.company ?? "");
  const title = normalizePostingText(result.title ?? "");
  if (
    ![company, title].every((value) =>
      sources.some((source) => containsPhrase(source, value)),
    )
  )
    return { state: "extraction_failed" };
  const locations = normalizePostingText(result.location ?? "")
    .split(";")
    .map((place) => place.trim())
    .filter((place) => sources.some((source) => containsPhrase(source, place)));
  const location =
    locations.filter((place) => !bareRemote(place)).join("; ") || null;
  const workMode =
    result.work_mode ?? (locations.some(bareRemote) ? "remote" : null);
  const start = visible.indexOf(description_start.trim());
  const end = visible.lastIndexOf(description_end.trim());
  if (start < 0 || end < start) return { state: "extraction_failed" };
  const apply_url = applicationLink(html, page.url);
  const alias = postingAlias(
    page.url,
    canonicalLink(html, page.url),
    apply_url,
    null,
  );
  const parsed = manualJobSchema.safeParse({
    company,
    title,
    url: page.url.href,
    description: visible.slice(start, end + description_end.trim().length),
    apply_url,
    location,
    work_mode: workMode,
    posted_at: isoDate(result.date_posted),
  });
  if (!parsed.success) return { state: "not_posting" };
  const expiryEvidence = text(result.valid_through_evidence);
  const deadline =
    expiryEvidence && visible.includes(expiryEvidence)
      ? endDate(result.valid_through)
      : null;
  const identifier = normalizePostingText(result.posting_id ?? "");
  const agentId = containsPhrase(content, identifier)
    ? structuredIdentifierKey(company, identifier).replace(
        /^json-ld-/u,
        "agent-",
      )
    : null;
  const posting = {
    ...parsed.data,
    valid_through: null,
    identity_keys: [
      ...identityKeys(company, null, page.url, alias),
      ...(agentId ? [agentId] : []),
    ],
  };
  return {
    state: "open",
    posting,
    extraction: "agent",
    deadlinePassed: deadline !== null && Date.parse(deadline) < now,
  };
}
