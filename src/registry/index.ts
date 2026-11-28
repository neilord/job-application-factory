import { decodeHTML } from "entities";
import { fetchBoard } from "../discovery/adapters.js";
import type { PublicHttp } from "../discovery/http.js";
import { JafError } from "../errors.js";
import { normalizeCompany } from "../store/identity.js";
import type { Store } from "../store/index.js";
import { type BoardSpec, boardUrl } from "./schema.js";

async function providerCompanyName(
  spec: BoardSpec,
  http: PublicHttp,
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
  if (spec.ats === "ashby" || spec.ats === "lever") {
    const page = await http.html(boardUrl(spec));
    const head = /<head\b[^>]*>([\s\S]*?)<\/head>/iu.exec(page)?.[1];
    // Both hosted boards publish the account's display name as "<name> Jobs".
    const title = head?.match(
      /<meta\s+property=(["'])og:title\1\s+content=(["'])(.*?)\2\s*\/?\s*>/iu,
    )?.[3];
    return title
      ? decodeHTML(title)
          .replace(/\s+jobs\s*$/iu, "")
          .trim() || null
      : null;
  }
  return null;
}

// Iberian forms that ATS accounts often append, e.g. "Unipessoal Lda".
const iberianSuffixes = /(?:\s(?:unipessoal|lda|sl|slu))+$/u;

/**
 * Compares employer names while ignoring case, diacritics, punctuation,
 * "&" versus "and", and trailing legal suffixes such as GmbH or S.A.
 */
export function employerKey(name: string): string {
  const key = normalizeCompany(
    name
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/&/gu, " and "),
  );
  return key.replace(iberianSuffixes, "") || key;
}

export async function verifyAndRegisterBoard(
  store: Store,
  http: PublicHttp,
  spec: BoardSpec,
  actor: string,
) {
  const { jobs, companyNames } = await fetchBoard(spec, http);
  if (actor === "scout") {
    if (!companyNames.length) {
      const name = await providerCompanyName(spec, http);
      if (name) companyNames.push(name);
    }
    if (
      !companyNames.length ||
      companyNames.some(
        (name) => employerKey(name) !== employerKey(spec.company),
      )
    ) {
      throw new JafError(
        "DISCOVERY",
        "Scout could not corroborate the proposed employer using ATS metadata.",
        { company: spec.company, provider_names: companyNames },
      );
    }
  }
  const board = store.registerBoard({
    ats: spec.ats,
    slug: spec.slug,
    company: spec.company,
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

export async function runBoards<
  T extends { ats: string; slug: string },
  R extends object,
>(boards: T[], run: (board: T) => Promise<R>) {
  const results = [];
  const failures = [];
  for (const board of boards) {
    try {
      results.push({ ats: board.ats, slug: board.slug, ...(await run(board)) });
    } catch (error) {
      if (!(error instanceof JafError)) throw error;
      failures.push({
        ats: board.ats,
        slug: board.slug,
        code: error.code,
        message: error.message,
        details: error.details,
      });
    }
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
