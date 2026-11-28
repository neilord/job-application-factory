import { fetchBoard, limiterKey } from "../../discovery/adapters.js";
import { PublicHttp } from "../../discovery/http.js";
import { feedConcurrency } from "../../discovery/limiter.js";
import { JafError } from "../../errors.js";
import { runBoards } from "../../registry/index.js";
import {
  atsSchema,
  boardFromRow,
  registeredSpec,
} from "../../registry/schema.js";
import { summarizeFailures } from "../../scout/index.js";
import { validate } from "../../validation.js";
import { type CommandDefinition, parseOptions } from "../command.js";

/** Minimum gap between progress lines on stderr. */
const progressIntervalMs = 5000;

export const command: CommandDefinition = {
  summary: "Refresh public ATS feeds into the SQLite job store.",
  usage: "jaf discover [--ats <ats> [--slug <slug>]] [--limit <boards>]",
  run(args, context) {
    const { values } = parseOptions(args, {
      ats: { type: "string" },
      slug: { type: "string" },
      limit: { type: "string" },
    });
    const ats =
      values.ats === undefined
        ? undefined
        : validate(atsSchema, values.ats, "ATS");
    const slug = values.slug?.trim().toLowerCase();
    if (values.slug !== undefined && (!ats || !slug))
      throw new JafError("USAGE", "--slug requires --ats and a nonempty slug.");
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (
      values.limit !== undefined &&
      (!/^[1-9]\d*$/u.test(values.limit) || !Number.isSafeInteger(limit))
    )
      throw new JafError("USAGE", "--limit must be a positive integer.");
    return context.withStore(async (store) => {
      const http = PublicHttp.forWorkspace(context.workspace);
      const candidates = store
        .listBoards(ats)
        .filter(
          (board) => board.ats !== "manual" && (!slug || board.slug === slug),
        );
      const boards = candidates.filter((board) => board.status === "active");
      if (slug && !boards.length) {
        if (ats && store.getBoard(ats, slug)?.status === "disabled")
          throw new JafError(
            "CONFLICT",
            `Board is disabled. Run jaf boards enable ${ats} ${slug} first.`,
          );
        throw new JafError("NOT_FOUND", "Active board is not registered.");
      }
      const registered = slug
        ? boards
        : boards.filter((board) => registeredSpec(board));
      const selected = registered.slice(0, limit);
      const started = Date.now();
      let fetched = 0;
      let lastProgress = started;
      const summary = await runBoards(
        selected,
        async (board) => {
          const { jobs, source } = await fetchBoard(boardFromRow(board), http);
          const result = store.refreshBoard(board, jobs, source);
          fetched += result.fetched;
          return result;
        },
        {
          limits: feedConcurrency,
          host: (board) => {
            const spec = registeredSpec(board);
            return spec ? limiterKey(spec) : board.url;
          },
          onProgress({ done, total, failed }) {
            const now = Date.now();
            if (done < total && now - lastProgress < progressIntervalMs) return;
            lastProgress = now;
            context.progress?.({
              command: "discover",
              done,
              total,
              failed,
              fetched,
              elapsed_ms: now - started,
            });
          },
        },
      );
      const { results, failures } = summary;
      const result = {
        results,
        failures,
        failure_summary: summarizeFailures(
          failures.map(({ ats, slug, message }) => ({
            board: { ats, slug },
            reason: message,
          })),
        ),
        skipped: boards.length - registered.length,
        disabled: candidates.length - boards.length,
        totals: {
          boards: selected.length,
          succeeded: results.length,
          failed: failures.length,
          fetched,
          added: results.reduce((sum, { added }) => sum + added, 0),
          closed: results.reduce((sum, { closed }) => sum + closed, 0),
        },
        elapsed_ms: Date.now() - started,
      };
      // One unreachable board must not hide the rest of a large refresh:
      // discovery fails only when no attempted board could be refreshed.
      if (failures.length && !results.length)
        throw new JafError(
          "DISCOVERY",
          `${failures.length} job board(s) failed.`,
          result,
        );
      return result;
    });
  },
};
