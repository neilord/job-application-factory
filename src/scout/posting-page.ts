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

const pageTextLimit = 24_000;
export function visiblePostingText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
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
        /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/gu,
      ),
      ([, name, quoted, single, bare]) => [
        name?.toLowerCase(),
        decodeHTML(quoted ?? single ?? bare ?? ""),
      ],
    ),
  );
}

/** Scan tag boundaries once, including when a page omits closing tags. */
function* pairedTags(html: string, name: "script" | "a") {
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

function structuredLocation(posting: Fields, remote: boolean) {
  const places = list(posting.jobLocation).map(jobLocation);
  const applicant = list(posting.applicantLocationRequirements)
    .map(locationName)
    .filter(Boolean);
  // For remote listings the applicant geography takes precedence over the office.
  const locations = remote
    ? (applicant.length ? applicant : places)
        .filter(Boolean)
        .map((place) => `Remote, ${place}`)
    : places.filter(Boolean);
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
    /^\/(?:careers|jobs|search|search-jobs|open-positions|apply|application|login|signin|sign-in)?\/?$/iu.test(
      url.pathname,
    )
  )
    return null;
  return url;
}

function canonicalLink(html: string, fetched: URL) {
  for (const [, tag] of html.matchAll(/<link\b([^>]*)>/giu)) {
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
        ...postingIdKeys(url),
      ]),
      ...(identifier
        ? [
            `identifier:${normalizeCompany(company)}:${normalizeIdentity(identifier)}`,
          ]
        : []),
    ]),
  ];
}

export type PostingPage = { url: URL; html: string };
export type ExtractedPosting =
  | { state: "open"; posting: ScoutedPosting; extraction: "json_ld" | "agent" }
  | { state: "expired" | "gone"; posting?: ScoutedPosting }
  | { state: "not_posting" | "extraction_failed" };

export function readStructuredPosting(
  page: PostingPage,
  now = Date.now(),
): ExtractedPosting | null {
  const jobs = jsonLdPostings(page.html);
  const canonical = canonicalLink(page.html, page.url);
  const target = jobs.filter((node) => {
    const url = sameSitePosting(node.url, page.url);
    return (
      url &&
      [page.url, canonical].some(
        (candidate) =>
          candidate !== null && postingUrlKey(candidate) === postingUrlKey(url),
      )
    );
  });
  const job = (target.length ? target : jobs)[0];
  if (!job) return null;
  if (jobs.length > 1 && target.length !== 1) return { state: "not_posting" };
  const url = sameSitePosting(job.url, page.url) ?? canonical ?? page.url;
  const valid_through = endDate(job.validThrough);
  const expired = valid_through !== null && Date.parse(valid_through) < now;
  const company = list(job.hiringOrganization)
    .map((value) => text(object(value).name) ?? text(value))
    .find(Boolean);
  const remote = list(job.jobLocationType).some(
    (value) => text(value)?.toUpperCase() === "TELECOMMUTE",
  );
  const rawIdentifier = object(job.identifier).value ?? job.identifier;
  const identifier =
    typeof rawIdentifier === "number" && Number.isSafeInteger(rawIdentifier)
      ? String(rawIdentifier)
      : text(rawIdentifier);
  const description = text(job.description);
  const parsed = manualJobSchema.safeParse({
    title: text(job.title ?? job.name),
    company,
    description:
      description &&
      visiblePostingText(
        !/<[a-z]/iu.test(description) && /&lt;[a-z]/iu.test(description)
          ? decodeHTML(description)
          : description,
      ),
    url: url.href,
    apply_url: applicationLink(page.html, page.url),
    location: structuredLocation(job, remote),
    work_mode: remote ? "remote" : null,
    posted_at: isoDate(job.datePosted),
  });
  if (!parsed.success || !company) return expired ? { state: "expired" } : null;
  const posting = {
    ...parsed.data,
    valid_through,
    identity_keys: identityKeys(company, identifier, page.url, url),
  };
  return expired
    ? { state: "expired", posting }
    : { state: "open", posting, extraction: "json_ld" };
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

export function readAgentPosting(
  page: PostingPage,
  visible: string,
  result: z.output<typeof pageExtractionSchema>["pages"][number],
  now = Date.now(),
): ExtractedPosting {
  const {
    company,
    title,
    description_start,
    description_end,
    closure_evidence,
  } = result;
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
    !company?.trim() ||
    !title?.trim() ||
    !description_start?.trim() ||
    !description_end?.trim()
  )
    return { state: "not_posting" };
  const start = visible.indexOf(description_start.trim());
  const end = visible.lastIndexOf(description_end.trim());
  if (start < 0 || end < start) return { state: "extraction_failed" };
  const url = canonicalLink(page.html, page.url) ?? page.url;
  const parsed = manualJobSchema.safeParse({
    company,
    title,
    url: url.href,
    description: visible.slice(start, end + description_end.trim().length),
    apply_url: applicationLink(page.html, page.url),
    location: text(result.location),
    work_mode: result.work_mode,
    posted_at: isoDate(result.date_posted),
  });
  if (!parsed.success) return { state: "not_posting" };
  const expiryEvidence = text(result.valid_through_evidence);
  const valid_through =
    expiryEvidence && visible.includes(expiryEvidence)
      ? endDate(result.valid_through)
      : null;
  const posting = {
    ...parsed.data,
    valid_through,
    identity_keys: identityKeys(
      company,
      text(result.posting_id),
      page.url,
      url,
    ),
  };
  return valid_through && Date.parse(valid_through) < now
    ? { state: "expired", posting }
    : { state: "open", posting, extraction: "agent" };
}
