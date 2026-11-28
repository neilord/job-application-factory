import { loadPreferences } from "../../config/index.js";
import { PublicHttp } from "../../discovery/http.js";
import { JafError } from "../../errors.js";
import { registerBoards } from "../../registry/index.js";
import { registeredSpec } from "../../registry/schema.js";
import {
  proposeBoards,
  scoutReport,
  scoutRounds,
  summarizeFailures,
} from "../../scout/index.js";
import {
  type CommandDefinition,
  humanOutput,
  parseOptions,
} from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Research matching employers and register their verified public job boards.",
  usage: "jaf scout [--count <1–100>]",
  run(args, context) {
    const { values } = parseOptions(args, { count: { type: "string" } });
    const raw = values.count ?? "100";
    const count = Number(raw);
    if (!/^[1-9][0-9]{0,2}$/u.test(raw) || count > 100) {
      throw new JafError(
        "USAGE",
        "--count must be an integer between 1 and 100.",
      );
    }
    const preferences = loadPreferences(context.workspace);
    return context.withStore(async (store) => {
      const http = PublicHttp.forWorkspace(context.workspace);
      const { results, failures, evidence, rounds } = await scoutRounds({
        count,
        // Seeded or unsupported boards are never discovered, so their
        // employers stay open to scout.
        registered: store
          .listBoards()
          .filter((board) => registeredSpec(board))
          .map(({ ats, slug, company }) => ({ ats, slug, company })),
        propose: (remaining, known) =>
          proposeBoards(preferences, remaining, known),
        register: (specs) => registerBoards(store, http, specs, "scout"),
      });
      if (!results.length && !failures.length)
        throw new JafError(
          "DISCOVERY",
          "Scout found no valid new board proposals.",
          { rounds },
        );
      const failed = failures.map(({ ats, slug, message, details }) => ({
        board: { ats, slug },
        reason: message,
        ...(details === undefined ? {} : { details }),
      }));
      const result = {
        results,
        failed,
        failure_summary: summarizeFailures(failed),
        empty_boards: results
          .filter(({ postings }) => postings === 0)
          .map(({ ats, slug }) => ({ ats, slug })),
        requested: count,
        rounds,
        evidence,
        [humanOutput]: scoutReport({
          results,
          failed,
          requested: count,
          rounds,
        }),
      };
      if (!results.length)
        throw new JafError("DISCOVERY", "Scout registered no boards.", result);
      return result;
    });
  },
};
