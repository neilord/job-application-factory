import { fileURLToPath } from "node:url";
import { fetchBoard, limiterKey } from "../../discovery/adapters.js";
import { PublicHttp } from "../../discovery/http.js";
import { feedConcurrency } from "../../discovery/limiter.js";
import { JafError } from "../../errors.js";
import {
  registerBoards,
  requireSuccessfulBoards,
  runBoards,
  verifyAndRegisterBoard,
} from "../../registry/index.js";
import {
  atsSchema,
  boardFromRow,
  boardFromUrl,
  boardSchema,
  packSchema,
  registeredSpec,
} from "../../registry/schema.js";
import {
  filterRegistry,
  loadRegistry,
  parseCountryList,
  registryBoard,
} from "../../registry/shipped.js";
import { validate } from "../../validation.js";
import {
  type CommandDefinition,
  humanOutput,
  parseOptions,
  readJson,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Register, list, validate, import, disable, or enable public ATS boards.",
  usage: [
    "jaf boards add <ats> <slug> --company <name> [--region eu|global|de|com]",
    "jaf boards add [<ats>] <teamtailor-or-personio-url> --company <name>",
    "jaf boards list [--ats <ats>]",
    "jaf boards validate [<ats> <slug>]",
    "jaf boards import <pack.json|example>",
    "jaf boards import registry [--countries <ISO,...>] [--remote]",
    "jaf boards disable <ats> <slug>",
    "jaf boards enable <ats> <slug>",
  ].join("\n       "),
  async run([action, ...args], context) {
    switch (action) {
      case "add": {
        const {
          positionals: [first, second],
          values,
        } = parseOptions(
          args,
          { company: { type: "string" }, region: { type: "string" } },
          [1, 2],
        );
        const input = second ?? first ?? "";
        const detected = boardFromUrl(input);
        if (!second && !detected)
          throw new JafError(
            "USAGE",
            "Expected an ATS and slug or a hosted Teamtailor or Personio URL.",
          );
        if (
          detected &&
          ((second && detected.ats !== first) ||
            (values.region !== undefined && values.region !== detected.region))
        )
          throw new JafError(
            "USAGE",
            "The supplied ATS or region does not match the board URL.",
          );
        const board = validate(
          boardSchema,
          {
            ats: detected?.ats ?? first,
            slug: detected?.slug ?? second,
            company: required(values.company, "company"),
            region: detected?.region ?? values.region,
          },
          "board",
        );
        return context.withStore((store) =>
          verifyAndRegisterBoard(
            store,
            PublicHttp.forWorkspace(context.workspace),
            board,
            "boards add",
          ),
        );
      }
      case "list": {
        const { values } = parseOptions(args, { ats: { type: "string" } });
        const ats =
          values.ats === undefined
            ? undefined
            : validate(atsSchema, values.ats, "ATS");
        return context.withStore((store) => ({
          boards: store.listBoards(ats),
        }));
      }
      case "validate": {
        const {
          positionals: [provider, slug],
        } = parseOptions(args, {}, args.length ? 2 : 0);
        return context.withStore(async (store) => {
          const http = PublicHttp.forWorkspace(context.workspace);
          const boards = store
            .listBoards(
              provider ? validate(atsSchema, provider, "ATS") : undefined,
            )
            .filter(
              (board) =>
                board.ats !== "manual" &&
                // Untargeted validation skips disabled boards; naming one
                // still checks it.
                (slug
                  ? board.slug === slug.toLowerCase()
                  : board.status === "active"),
            );
          if (slug && !boards.length)
            throw new JafError("NOT_FOUND", "Board is not registered.");
          return requireSuccessfulBoards(
            await runBoards(
              boards,
              async (board) => {
                const { jobs } = await fetchBoard(boardFromRow(board), http);
                return jobs.length
                  ? { postings: jobs.length }
                  : { postings: 0, note: "The feed is reachable and empty." };
              },
              {
                limits: feedConcurrency,
                host: (board) => {
                  const spec = registeredSpec(board);
                  return spec ? limiterKey(spec) : board.url;
                },
              },
            ),
          );
        });
      }
      case "import": {
        const {
          positionals: [file],
          values,
        } = parseOptions(
          args,
          { countries: { type: "string" }, remote: { type: "boolean" } },
          1,
        );
        if (file === "registry") {
          const filter = {
            ...(values.countries !== undefined && {
              countries: parseCountryList(values.countries),
            }),
            ...(values.remote && { remote: true }),
          };
          const registry = loadRegistry();
          const matched = filterRegistry(registry.boards, filter);
          return context.withStore((store) => {
            const { added, existing, conflicts } = store.importBoards(
              matched.map(registryBoard),
            );
            return {
              source: registry.source,
              built_at: registry.builtAt,
              available: registry.boards.length,
              matched: matched.length,
              added,
              existing,
              conflicts,
              filter,
            };
          });
        }
        if (values.countries !== undefined || values.remote)
          throw new JafError(
            "USAGE",
            "--countries and --remote apply only to jaf boards import registry.",
          );
        const path =
          file === "example"
            ? fileURLToPath(
                new URL("../../../data/boards.example.json", import.meta.url),
              )
            : (file as string);
        const { boards } = validate(packSchema, readJson(path), "board pack");
        return context.withStore(async (store) =>
          requireSuccessfulBoards(
            await registerBoards(
              store,
              PublicHttp.forWorkspace(context.workspace),
              boards,
              "boards import",
            ),
          ),
        );
      }
      case "disable":
      case "enable": {
        const {
          positionals: [provider, slug],
        } = parseOptions(args, {}, 2);
        const ats = validate(atsSchema, provider, "ATS");
        const name = required(slug, "slug").trim().toLowerCase();
        return context.withStore((store) => {
          const result = store.setBoardEnabled(ats, name, action === "enable");
          const label = `${ats}:${name}`;
          return {
            ...result,
            [humanOutput]:
              action === "enable"
                ? [
                    `${result.changed ? "Enabled" : "Already enabled:"} ${label}. Discovery includes it again; its ranked jobs return to the queue.`,
                    ...(result.next_step
                      ? [
                          `${result.unranked_jobs} of its ${result.open_jobs} open job(s) are not ranked yet. Run ${result.next_step} to queue them.`,
                        ]
                      : []),
                  ].join("\n")
                : [
                    `${result.changed ? "Disabled" : "Already disabled:"} ${label}. Discovery skips it and its ${result.open_jobs} open job(s) are excluded from the queue (kept, not deleted).`,
                    ...(result.claimed_jobs
                      ? [
                          `${result.claimed_jobs} job(s) from it are claimed now; those attempts continue until recorded or skipped.`,
                        ]
                      : []),
                  ].join("\n"),
          };
        });
      }
      default:
        throw new JafError(
          "USAGE",
          "Expected boards add, list, validate, import, disable, or enable. Run jaf boards --help.",
        );
    }
  },
};
