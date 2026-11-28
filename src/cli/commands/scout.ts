import { loadPreferences } from "../../config/index.js";
import { PublicHttp } from "../../discovery/http.js";
import { JafError } from "../../errors.js";
import { registerBoards } from "../../registry/index.js";
import { scoutBoards } from "../../scout/index.js";
import { type CommandDefinition, parseOptions } from "../command.js";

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
      const proposals = await scoutBoards(preferences, count);
      if (!proposals.length)
        throw new JafError(
          "DISCOVERY",
          "Scout found no valid board proposals.",
        );
      const { results, failures } = await registerBoards(
        store,
        PublicHttp.forWorkspace(context.workspace),
        proposals.map(({ spec }) => spec),
        "scout",
      );
      const evidence = proposals.map(({ spec, evidence_url }) => ({
        ats: spec.ats,
        slug: spec.slug,
        evidence_url,
      }));
      const failed = failures.map(({ ats, slug, message }) => ({
        board: { ats, slug },
        reason: message,
      }));
      const result = { results, failed, requested: count, evidence };
      if (!results.length)
        throw new JafError("DISCOVERY", "Scout registered no boards.", result);
      return result;
    });
  },
};
