import { fetchBoard } from "../discovery/adapters.js";
import type { PublicHttp } from "../discovery/http.js";
import { JafError } from "../errors.js";
import type { Store } from "../store/index.js";
import { type BoardSpec, boardUrl } from "./schema.js";

export async function verifyAndRegisterBoard(
  store: Store,
  http: PublicHttp,
  spec: BoardSpec,
  actor: string,
) {
  const { jobs } = await fetchBoard(spec, http);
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
