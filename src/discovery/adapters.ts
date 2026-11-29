import { decodeHTML, escapeText } from "entities";
import { convert } from "html-to-text";
import { JafError } from "../errors.js";
import {
  countryCode,
  countryName,
  leadingCountry,
} from "../geography/countries.js";
import { locationCountries, unrestrictedRemote } from "../geography/index.js";
import { type BoardSpec, boardUrl } from "../registry/schema.js";
import type { DiscoveredJob } from "../store/types.js";
import type { PublicHttp } from "./http.js";
import {
  invalidXml,
  parseXml,
  type XmlElement,
  xmlChild,
  xmlChildren,
  xmlText,
} from "./xml.js";

type Row = Record<string, unknown>;
type JobFields = {
  id: unknown;
  title: unknown;
  url: unknown;
  apply?: unknown;
  location?: unknown;
  secondary?: unknown;
  countryCode?: unknown;
  mode?: unknown;
  date?: unknown;
  plain?: unknown;
  html?: unknown[];
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function row(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function location(value: unknown, primaryCountry?: unknown): string | null {
  const outer = row(value);
  const fields = { ...outer, ...row(outer.location) };
  const code = [
    primaryCountry,
    fields.country_code,
    fields.countryCode,
    fields.country,
    fields.country_name,
  ]
    .map(text)
    .filter((value): value is string => value !== null)
    .map((value) => countryCode(value) ?? countryCode(value.toUpperCase()))
    .find((code) => code !== undefined);
  const country = code ? countryName(code) : undefined;
  const place =
    text(value) ??
    text(fields.location_str) ??
    text(fields.location) ??
    ([
      text(fields.city),
      text(fields.region ?? fields.state_name ?? fields.state),
    ]
      .filter(Boolean)
      .join(", ") ||
      text(fields.name) ||
      (!country ? text(fields.country ?? fields.country_name) : null));
  if (!country) return place;
  if (!place) return country;
  const modeScope =
    /^(remote|hybrid|on[- ]?site)(?:\s*[-–—,:]\s*|\s+(?:in\s+)?)(.+)$/iu.exec(
      place,
    );
  if (countryCode(modeScope?.[2] ?? place)) {
    return modeScope ? `${modeScope[1]}, ${country}` : country;
  }
  const tail = place.split(",").at(-1)?.trim();
  return tail?.toLowerCase() === country.toLowerCase()
    ? place
    : `${place}, ${country}`;
}

function ashbyLocation(
  value: unknown,
  primaryAddress?: unknown,
): string | null {
  const fields = row(value);
  const address = row(primaryAddress ?? fields.address);
  const postal = row(address.postalAddress ?? address);
  return location(
    {
      ...fields,
      location: text(value) ?? fields.location,
      city: postal.addressLocality ?? fields.city,
      region: postal.addressRegion ?? fields.region,
    },
    postal.addressCountry,
  );
}

function workMode(value: unknown): DiscoveredJob["work_mode"] {
  switch (
    text(value)
      ?.toLowerCase()
      .replace(/[\s_-]+/gu, "")
  ) {
    case "remote":
      return "remote";
    case "hybrid":
      return "hybrid";
    case "onsite":
      return "onsite";
    default:
      return null;
  }
}

function timestamp(value: unknown): string | null {
  const ms = typeof value === "number" ? value : Date.parse(text(value) ?? "");
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function htmlToText(value: string): string {
  return convert(value, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
    ],
    limits: { maxInputLength: 32 * 1024 * 1024 },
  }).trim();
}

function greenhouseHtml(content: unknown): string | null {
  const value = text(content);
  // Greenhouse often wraps the entire HTML body in an extra layer of entities.
  return value &&
    /&lt;\/?[a-z][^&]*&gt;/iu.test(value) &&
    !/<\/?[a-z]/iu.test(value)
    ? decodeHTML(value)
    : value;
}

function httpUrl(value: unknown): URL | null {
  const href = text(value);
  const url = href && URL.parse(href);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|gh_src$|lever-source$|fbclid$|gclid$)/iu.test(key))
      url.searchParams.delete(key);
  }
  return url;
}

/**
 * Greenhouse's own hosted application form for a posting. A board's
 * `absolute_url` often points at the employer's careers site, which loads the
 * form in a cross-origin iframe that jaf cannot fill, and the hosted
 * `job-boards.greenhouse.io/<board>/jobs/<id>` posting page may send such
 * boards to the employer too. The embed page rendered the full form directly,
 * without a redirect from `job-boards.greenhouse.io`, on every board checked;
 * boards hosted in the EU keep their EU host.
 */
export function greenhouseApplyUrl(
  slug: string,
  id: unknown,
  absoluteUrl: unknown,
): string | null {
  const token =
    typeof id === "number" && Number.isSafeInteger(id) && id > 0
      ? String(id)
      : text(id);
  if (!token || !/^\d+$/u.test(token)) return null;
  const host = httpUrl(absoluteUrl)?.hostname.endsWith(".eu.greenhouse.io")
    ? "job-boards.eu.greenhouse.io"
    : "job-boards.greenhouse.io";
  const url = new URL(`https://${host}/embed/job_app`);
  url.searchParams.set("for", slug);
  url.searchParams.set("token", token);
  return url.href;
}

function fields(board: BoardSpec, job: Row): JobFields | null {
  switch (board.ats) {
    case "ashby":
      if (job.isListed === false) return null;
      return {
        id:
          job.id ?? httpUrl(job.jobUrl)?.pathname.split("/").filter(Boolean)[1],
        title: job.title,
        url: job.jobUrl,
        apply: job.applyUrl,
        location: ashbyLocation(job.location, job.address),
        secondary: Array.isArray(job.secondaryLocations)
          ? job.secondaryLocations.map((entry) => ashbyLocation(entry))
          : null,
        mode: job.workplaceType ?? (job.isRemote === true ? "remote" : null),
        date: job.publishedAt,
        plain: job.descriptionPlain,
        html: [job.descriptionHtml],
      };
    case "greenhouse":
      if (job.internal_job_id === null) return null; // Prospect post.
      return {
        id: job.id,
        title: job.title,
        url: job.absolute_url,
        apply: greenhouseApplyUrl(board.slug, job.id, job.absolute_url),
        location: job.location,
        secondary: job.offices,
        date: job.first_published,
        html: [greenhouseHtml(job.content)],
      };
    case "lever": {
      const categories = row(job.categories);
      return {
        id: job.id,
        title: job.text,
        url: job.hostedUrl,
        apply: job.applyUrl,
        location: categories.location,
        secondary: Array.isArray(categories.allLocations)
          ? categories.allLocations.filter(
              (place) => text(place) !== text(categories.location),
            )
          : null,
        countryCode: job.country,
        mode: job.workplaceType,
        date: job.createdAt,
        plain:
          job.descriptionBodyPlain && !Array.isArray(job.lists)
            ? job.descriptionBodyPlain
            : null,
        html: [
          job.description,
          ...(Array.isArray(job.lists)
            ? job.lists.flatMap((list) => [row(list).text, row(list).content])
            : []),
          job.additional,
        ],
      };
    }
    case "recruitee":
      return {
        id: job.id,
        title: job.title,
        url: job.careers_url,
        apply: job.careers_apply_url,
        location: job.location,
        secondary: job.locations,
        countryCode: job.country_code ?? job.country,
        mode:
          job.hybrid === true
            ? "hybrid"
            : job.remote === true
              ? "remote"
              : job.on_site === true
                ? "onsite"
                : null,
        date: job.published_at,
        html: [job.description, job.requirements],
      };
    case "workable": {
      const id = text(job.shortcode) ?? text(job.id);
      return {
        id,
        title: job.title,
        url:
          job.url ??
          job.shortlink ??
          (id
            ? `https://apply.workable.com/${board.slug}/j/${encodeURIComponent(id)}/`
            : null),
        apply: job.application_url,
        location: job.location,
        secondary: job.locations,
        mode:
          job.workplace_type ??
          row(job.location).workplace_type ??
          (job.telecommuting === true ||
          row(job.location).telecommuting === true
            ? "remote"
            : null),
        date: job.published_at ?? job.created_at,
        html: [job.description, job.requirements, job.benefits],
      };
    }
    case "personio":
    case "teamtailor":
      return null;
  }
}

function personioCountry(element: XmlElement | undefined) {
  for (const field of [
    "country",
    "countryCode",
    "country_code",
    "countryName",
  ]) {
    const value = xmlText(element, field);
    const code =
      value && (countryCode(value) ?? countryCode(value.toUpperCase()));
    if (code) return code;
  }
}

function subcompanyCountry(name: string | undefined) {
  if (!name) return undefined;
  const countries = new Set<string>();
  for (const { index } of name.matchAll(/(?<![\p{L}\p{N}])\p{L}+/gu)) {
    const suffix = name.slice(index);
    const match = leadingCountry(suffix);
    // Two-letter tokens in a company name can be business suffixes or initials.
    if (match && suffix.length - match.rest.length > 2)
      countries.add(match.code);
  }
  return countries.size === 1 ? [...countries][0] : undefined;
}

function personioOffice(element: XmlElement | undefined) {
  return {
    label:
      text(element?.text) ??
      xmlText(element, "city") ??
      xmlText(element, "name"),
    country: personioCountry(element),
  };
}

async function xmlPage(board: BoardSpec, url: URL, http: FeedHttp) {
  const root = parseXml(await http.xml(url), url);
  if (board.ats === "teamtailor") {
    const channels = xmlChildren(root, "channel");
    const channel = channels[0];
    const company = xmlText(channel, "title");
    if (
      root.name !== "rss" ||
      root.text.trim() ||
      channels.length !== 1 ||
      channel?.text.trim() ||
      !company ||
      !httpUrl(xmlText(channel, "link"))
    )
      throw invalidXml(url);
    const rows = xmlChildren(channel, "item").map((item): JobFields => {
      const locations = xmlChildren(
        xmlChild(item, "tt:locations"),
        "tt:location",
      ).map((place) => ({
        city: xmlText(place, "tt:city"),
        name: xmlText(place, "tt:name"),
        country: xmlText(place, "tt:country"),
      }));
      const remote = xmlText(item, "remoteStatus");
      return {
        id: xmlText(item, "guid"),
        title: xmlText(item, "title"),
        url: xmlText(item, "link"),
        location: locations[0],
        secondary: locations.slice(1),
        mode: remote === "fully" ? "remote" : remote,
        date: xmlText(item, "pubDate"),
        html: [xmlText(item, "description")],
      };
    });
    return { rows, count: rows.length, companyNames: [company] };
  }

  if (
    root.name !== "workzag-jobs" ||
    root.text.trim() ||
    root.children.some(({ name }) => name !== "position")
  )
    throw invalidXml(url);
  const query = url.search;
  const rows = root.children.map((position): JobFields => {
    const office = personioOffice(xmlChild(position, "office"));
    const subcompany = xmlChild(position, "subcompany");
    const country =
      office.country ??
      personioCountry(position) ??
      (office.label &&
      (unrestrictedRemote(office.label, null) ||
        locationCountries(office.label).length)
        ? undefined
        : (personioCountry(subcompany) ?? subcompanyCountry(subcompany?.text)));
    const additional = xmlChildren(
      xmlChild(position, "additionalOffices"),
      "office",
    ).map(personioOffice);
    const id = xmlText(position, "id");
    const path = id && /^[1-9]\d*$/u.test(id) ? `/job/${id}` : null;
    const descriptions = xmlChildren(
      xmlChild(position, "jobDescriptions"),
      "jobDescription",
    );
    return {
      id,
      title: xmlText(position, "name"),
      url: path ? new URL(`${path}${query}`, url).href : null,
      apply: path ? new URL(`${path}/apply${query}`, url).href : null,
      location: location(office.label, country),
      secondary: additional.map((place) =>
        location(place.label, place.country),
      ),
      mode: /^hybrid\b/iu.test(office.label ?? "")
        ? "hybrid"
        : /^(remote|home[ -]?office)(?![\p{L}\p{N}])/iu.test(office.label ?? "")
          ? "remote"
          : null,
      date: xmlText(position, "createdAt"),
      html: descriptions.flatMap((section) => {
        const body = xmlText(section, "value");
        const heading = xmlText(section, "name");
        return body ? [heading ? escapeText(heading) : null, body] : [];
      }),
    };
  });
  return { rows, count: rows.length, companyNames: [] };
}

function normalize(job: JobFields, source: URL, index: number): DiscoveredJob {
  const id =
    typeof job.id === "number" && Number.isSafeInteger(job.id) && job.id > 0
      ? String(job.id)
      : text(job.id);
  const title = text(job.title);
  const url = httpUrl(job.url);
  const apply = httpUrl(job.apply ?? job.url);
  if (!id || !title || !url || !apply) {
    throw new JafError(
      "DISCOVERY",
      "Feed contains a posting without a valid ID, title, or URL.",
      { url: source.href, row: index },
    );
  }
  const secondary = Array.isArray(job.secondary)
    ? job.secondary.map((place) => location(place))
    : [];
  const description =
    text(job.plain) ??
    job.html
      ?.map(text)
      .filter((value): value is string => value !== null)
      .map(htmlToText)
      .filter(Boolean)
      .join("\n\n") ??
    "";
  return {
    ats_job_id: id,
    title,
    url: url.href,
    apply_url: apply.href,
    location:
      [
        ...new Set(
          [location(job.location, job.countryCode), ...secondary].filter(
            Boolean,
          ),
        ),
      ].join("; ") || null,
    work_mode: workMode(job.mode),
    posted_at: timestamp(job.date),
    description: description || null,
  };
}

export function feedUrl(board: BoardSpec): URL {
  const { ats, slug, region } = board;
  switch (ats) {
    case "ashby":
      return new URL(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
    case "greenhouse":
      return new URL(
        `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,
      );
    case "lever":
      return new URL(
        `https://api${region === "eu" ? ".eu" : ""}.lever.co/v0/postings/${slug}?mode=json`,
      );
    case "personio":
      return new URL("xml?language=en", boardUrl(board));
    case "recruitee":
      return new URL(`https://${slug}.recruitee.com/api/offers/`);
    case "teamtailor":
      return new URL("jobs.rss", boardUrl(board));
    case "workable":
      return new URL(
        `https://www.workable.com/api/accounts/${slug}?details=true`,
      );
  }
}

/**
 * The host a board's requests count against for concurrency limits.
 * Recruitee serves each account on its own subdomain but rate-limits them
 * together, so all Recruitee boards share one key.
 */
export function limiterKey(spec: BoardSpec): string {
  return spec.ats === "recruitee" ? "recruitee.com" : feedUrl(spec).host;
}

type FeedHttp = Pick<PublicHttp, "json" | "xml">;

export async function fetchBoard(board: BoardSpec, http: FeedHttp) {
  const source = feedUrl(board);
  const listing = await readBoard(board, source, http);
  if (listing.paginated) {
    // A deletion can shift a still-open posting behind the next offset.
    // Close only IDs absent from both complete scans, preferring the newer rows.
    const confirmation = await readBoard(board, source, http);
    if (board.ats === "teamtailor" && confirmation.jobs.size === 0) {
      throw new JafError(
        "DISCOVERY",
        "Teamtailor returned an empty feed while confirming a paginated listing.",
        { url: source.href },
      );
    }
    for (const [id, posting] of confirmation.jobs)
      listing.jobs.set(id, posting);
  }
  return {
    source: source.href,
    jobs: [...listing.jobs.values()],
    companyNames: [...listing.companyNames],
  };
}

async function jsonPage(board: BoardSpec, url: URL, http: FeedHttp) {
  const response = await http.json(url);
  const metadata = row(response);
  const rows: unknown =
    board.ats === "lever"
      ? response
      : metadata[board.ats === "recruitee" ? "offers" : "jobs"];
  const company = text(
    metadata.companyName ??
      metadata.company_name ??
      (["greenhouse", "workable"].includes(board.ats)
        ? metadata.name
        : undefined),
  );
  const total = row(metadata.meta).total;
  if (
    !Array.isArray(rows) ||
    (board.ats === "greenhouse" && total !== undefined && total !== rows.length)
  )
    throw new JafError(
      "DISCOVERY",
      "Feed returned an invalid or incomplete posting list.",
      { url: url.href },
    );
  const companyNames = company ? [company] : [];
  const postings = rows.map((raw) => {
    const item = row(raw);
    if (board.ats === "recruitee") {
      const company = text(item.company_name);
      if (company) companyNames.push(company);
    }
    return fields(board, item);
  });
  return { rows: postings, count: rows.length, companyNames };
}

async function readBoard(board: BoardSpec, source: URL, http: FeedHttp) {
  const jobs = new Map<string, DiscoveredJob>();
  const companyNames = new Set<string>();
  const pageSize = 100;
  const paginate = board.ats === "lever" || board.ats === "teamtailor";
  const xml = board.ats === "teamtailor" || board.ats === "personio";
  for (let offset = 0; offset < 20_000; offset += pageSize) {
    const url = new URL(source);
    if (board.ats === "lever") {
      url.searchParams.set("limit", String(pageSize));
      url.searchParams.set("skip", String(offset));
    } else if (board.ats === "teamtailor" && offset > 0) {
      url.searchParams.set("offset", String(offset));
    }
    const page = xml
      ? await xmlPage(board, url, http)
      : await jsonPage(board, url, http);
    for (const name of page.companyNames) companyNames.add(name);
    if (paginate && page.count > pageSize) {
      throw new JafError(
        "DISCOVERY",
        "Feed returned an invalid or incomplete posting list.",
        { url: url.href },
      );
    }
    for (const [index, posting] of page.rows.entries()) {
      if (!posting) continue;
      const normalized = normalize(posting, url, offset + index);
      const existing = jobs.get(normalized.ats_job_id);
      if (existing) {
        if (
          paginate ||
          existing.title !== normalized.title ||
          existing.url !== normalized.url
        ) {
          throw new JafError(
            "DISCOVERY",
            "Feed returned conflicting or repeated posting IDs.",
            { url: url.href },
          );
        }
        existing.location =
          [
            ...new Set(
              [existing.location, normalized.location].filter(Boolean),
            ),
          ].join("; ") || null;
      } else {
        jobs.set(normalized.ats_job_id, normalized);
      }
    }
    if (!paginate || page.count < pageSize)
      return { jobs, companyNames, paginated: offset > 0 };
  }
  throw new JafError("DISCOVERY", "Feed exceeded the pagination limit.", {
    url: source.href,
  });
}
