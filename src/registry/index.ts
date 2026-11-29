import { decodeHTML } from "entities";
import { fetchBoard } from "../discovery/adapters.js";
import type { PublicHttp } from "../discovery/http.js";
import { type ConcurrencyLimits, createLimiter } from "../discovery/limiter.js";
import { JafError } from "../errors.js";
import { normalizeCompany } from "../store/identity.js";
import type { Store } from "../store/index.js";
import { type BoardSpec, boardUrl } from "./schema.js";

/** The employer name from the provider's board metadata or hosted page. */
export async function providerCompanyName(
  spec: BoardSpec,
  http: Pick<PublicHttp, "json" | "html">,
): Promise<string | null> {
  if (spec.ats === "greenhouse") {
    const metadata = await http.json(
      `https://boards-api.greenhouse.io/v1/boards/${spec.slug}`,
    );
    return metadata &&
      typeof metadata === "object" &&
      "name" in metadata &&
      typeof metadata.name === "string"
      ? metadata.name.trim() || null
      : null;
  }
  if (spec.ats === "ashby" || spec.ats === "lever" || spec.ats === "personio") {
    const url = new URL(boardUrl(spec));
    if (spec.ats === "personio") url.searchParams.set("language", "en");
    const page = await http.html(url.href);
    const head = /<head\b[^>]*>([\s\S]*?)<\/head>/iu.exec(page)?.[1];
    const title = head?.match(
      /<meta\s+property=(["'])og:title\1\s+content=(["'])(.*?)\2\s*\/?\s*>/iu,
    )?.[3];
    if (!title) return null;
    const decoded = decodeHTML(title).trim();
    if (spec.ats === "personio")
      return (
        /^(?:Jobs at|Jobs bei)\s+(.+)$/iu.exec(decoded)?.[1]?.trim() || null
      );
    return decoded.replace(/\s+jobs$/iu, "").trim() || null;
  }
  return null;
}

// Iberian forms that ATS accounts often append, e.g. "Unipessoal Lda".
const iberianSuffixes = new Set(["unipessoal", "lda", "sl", "slu"]);

/**
 * Compares employer names while ignoring case, diacritics, punctuation,
 * "&" versus "and", and trailing legal suffixes such as GmbH or S.A.
 */
export function employerKey(name: string): string {
  const key = normalizeCompany(
    name
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/&/gu, " and ")
      // Collapse dotted "S.L." / "S.L.U." before punctuation splits them apart.
      .replace(/\bs\.l(\.u)?\b\.?/giu, (_, u) => (u ? "slu" : "sl")),
  );
  // A token loop rather than a repeated-group regex: provider-supplied names
  // must not be able to trigger quadratic backtracking.
  const words = key.split(" ");
  while (words.length > 1 && iberianSuffixes.has(words[words.length - 1] ?? ""))
    words.pop();
  return words.join(" ");
}

export async function verifyAndRegisterBoard(
  store: Store,
  http: PublicHttp,
  spec: BoardSpec,
  actor: string,
  { inferCompany = false } = {},
) {
  let company = spec.company;
  const { jobs, companyNames } = await fetchBoard(spec, http);
  if (actor === "scout") {
    if (!companyNames.length) {
      const name = await providerCompanyName(spec, http);
      if (name) companyNames.push(name);
    }
    if (inferCompany) company = companyNames[0] ?? "";
    if (
      !companyNames.length ||
      companyNames.some((name) => employerKey(name) !== employerKey(company))
    ) {
      throw new JafError(
        "DISCOVERY",
        "Scout could not corroborate the proposed employer using ATS metadata.",
        { company, provider_names: companyNames },
      );
    }
  }
  const board = store.registerBoard({
    ats: spec.ats,
    slug: spec.slug,
    company,
    url: boardUrl(spec),
    added_by: actor,
  });
  return { board, postings: jobs.length };
}

export function registerBoards(
  store: Store,
  http: PublicHttp,
  boards: BoardSpec[],
  actor: string,
) {
  return runBoards(boards, (spec) =>
    verifyAndRegisterBoard(store, http, spec, actor),
  );
}

export interface BoardFailure {
  ats: string;
  slug: string;
  code: string;
  message: string;
  details: unknown;
}

export interface BoardProgress {
  done: number;
  total: number;
  failed: number;
}

export interface RunBoardsOptions<T> {
  /** Runs boards concurrently under these limits; sequential when omitted. */
  limits?: ConcurrencyLimits;
  /** The host a board's requests go to, for the per-host limit. */
  host?: (board: T) => string;
  /** Called after each board settles. */
  onProgress?: (progress: BoardProgress) => void;
}

export async function runBoards<
  T extends { ats: string; slug: string },
  R extends object,
>(
  boards: T[],
  run: (board: T) => Promise<R>,
  options: RunBoardsOptions<T> = {},
) {
  const limiter = createLimiter(options.limits ?? { global: 1, perHost: 1 });
  type Settled =
    | ({ ats: string; slug: string } & R)
    | { failure: BoardFailure }
    | undefined;
  const settled: Settled[] = new Array(boards.length);
  let done = 0;
  let failed = 0;
  // An unexpected (non-JafError) failure is a bug rather than a board problem:
  // start no further boards, let those in flight settle, then rethrow it.
  let fatal: { error: unknown } | undefined;
  await Promise.all(
    boards.map((board, index) =>
      limiter.run(options.host?.(board) ?? "", async () => {
        if (fatal) return;
        try {
          settled[index] = {
            ats: board.ats,
            slug: board.slug,
            ...(await run(board)),
          };
        } catch (error) {
          if (!(error instanceof JafError)) {
            fatal ??= { error };
            return;
          }
          failed++;
          settled[index] = {
            failure: {
              ats: board.ats,
              slug: board.slug,
              code: error.code,
              message: error.message,
              details: error.details,
            },
          };
        }
        done++;
        options.onProgress?.({ done, total: boards.length, failed });
      }),
    ),
  );
  if (fatal) throw fatal.error;
  const results: ({ ats: string; slug: string } & R)[] = [];
  const failures: BoardFailure[] = [];
  for (const entry of settled) {
    if (!entry) continue;
    if ("failure" in entry) failures.push(entry.failure);
    else results.push(entry);
  }
  return { results, failures };
}

export function requireSuccessfulBoards<T extends { failures: unknown[] }>(
  result: T,
) {
  if (result.failures.length) {
    throw new JafError(
      "DISCOVERY",
      `${result.failures.length} job board(s) failed.`,
      result,
    );
  }
  return result;
}
