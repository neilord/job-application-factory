import {
  loadPreferences,
  loadYamlConfig,
  profileSchema,
} from "../../config/index.js";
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
import { scoutPostings } from "../../scout/postings.js";
import {
  type CommandDefinition,
  humanOutput,
  parseOptions,
} from "../command.js";

export const command: CommandDefinition = {
  summary: "Research verified public job boards or individual job postings.",
  usage: "jaf scout [--count <1–100>] | jaf scout --postings [--limit <1–100>]",
  run(args, context) {
    const { values } = parseOptions(args, {
      count: { type: "string" },
      postings: { type: "boolean" },
      limit: { type: "string" },
    });
    if (values.postings) {
      if (values.count !== undefined)
        throw new JafError(
          "USAGE",
          "--count is for board scout. Use --limit with --postings.",
        );
      const raw = values.limit ?? "40";
      const limit = Number(raw);
      if (!/^[1-9][0-9]{0,2}$/u.test(raw) || limit > 100)
        throw new JafError(
          "USAGE",
          "--limit must be an integer between 1 and 100.",
        );
      const preferences = loadPreferences(context.workspace);
      const profile = loadYamlConfig(context.workspace.profile, profileSchema);
      const languages = [
        ...new Set([
          ...profile.languages.map(({ language }) => language),
          ...(profile.primary_language ? [profile.primary_language] : []),
          ...Object.keys(preferences.cv_language_variants),
        ]),
      ];
      return context.withStore(async (store) => {
        const result = await scoutPostings({
          store,
          http: PublicHttp.forWorkspace(context.workspace),
          preferences,
          languages,
          limit,
        });
        return {
          ...result,
          [humanOutput]: [
            `Searched ${result.searched} query plans. Fetched ${result.fetched}/${result.candidates} candidates, imported ${result.imported}, and skipped ${result.duplicates} duplicates.`,
            ...result.results.map(
              ({ job_id, title, company, location }) =>
                `  #${job_id} ${title} at ${company}${location ? ` (${location})` : ""}`,
            ),
            ...Object.entries(result.rejections).map(
              ([reason, count]) => `  ${reason}: ${count}`,
            ),
            ...result.registered_boards.map(
              ({ board, postings }) =>
                `  Registered ${board.ats}:${board.slug} (${postings} postings).`,
            ),
          ].join("\n"),
        };
      });
    }
    if (values.limit !== undefined)
      throw new JafError("USAGE", "--limit requires --postings for scout.");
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
