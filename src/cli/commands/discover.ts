import { fetchBoard } from "../../discovery/adapters.js";
import { PublicHttp } from "../../discovery/http.js";
import { JafError } from "../../errors.js";
import { requireSuccessfulBoards, runBoards } from "../../registry/index.js";
import {
  atsSchema,
  boardFromRow,
  registeredSpec,
} from "../../registry/schema.js";
import { validate } from "../../validation.js";
import { type CommandDefinition, parseOptions } from "../command.js";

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
      const boards = store
        .listBoards(ats)
        .filter(
          (board) =>
            board.ats !== "manual" &&
            board.status === "active" &&
            (!slug || board.slug === slug),
        );
      if (slug && !boards.length)
        throw new JafError("NOT_FOUND", "Active board is not registered.");
      const registered = slug
        ? boards
        : boards.filter((board) => registeredSpec(board));
      const summary = await runBoards(
        registered.slice(0, limit),
        async (board) => {
          const { jobs, source } = await fetchBoard(boardFromRow(board), http);
          return store.refreshBoard(board, jobs, source);
        },
      );
      const result = { ...summary, skipped: boards.length - registered.length };
      requireSuccessfulBoards(result);
      return result;
    });
  },
};
