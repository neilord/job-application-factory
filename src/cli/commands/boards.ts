import { fileURLToPath } from "node:url";
import { fetchBoard } from "../../discovery/adapters.js";
import { PublicHttp } from "../../discovery/http.js";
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
  boardSchema,
  packSchema,
} from "../../registry/schema.js";
import { validate } from "../../validation.js";
import {
  type CommandDefinition,
  parseOptions,
  readJson,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary: "Register, list, validate, or import public ATS boards.",
  usage: [
    "jaf boards add <ats> <slug> --company <name> [--region eu|global]",
    "jaf boards list [--ats <ats>]",
    "jaf boards validate [<ats> <slug>]",
    "jaf boards import <pack.json|example>",
  ].join("\n       "),
  async run([action, ...args], context) {
    switch (action) {
      case "add": {
        const {
          positionals: [ats, slug],
          values,
        } = parseOptions(
          args,
          { company: { type: "string" }, region: { type: "string" } },
          2,
        );
        const board = validate(
          boardSchema,
          {
            ats,
            slug,
            company: required(values.company, "company"),
            region: values.region,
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
                (!slug || board.slug === slug.toLowerCase()),
            );
          if (slug && !boards.length)
            throw new JafError("NOT_FOUND", "Board is not registered.");
          return requireSuccessfulBoards(
            await runBoards(boards, async (board) => {
              const { jobs } = await fetchBoard(boardFromRow(board), http);
              return { postings: jobs.length };
            }),
          );
        });
      }
      case "import": {
        const {
          positionals: [file],
        } = parseOptions(args, {}, 1);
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
      default:
        throw new JafError(
          "USAGE",
          "Expected boards add, list, validate, or import. Run jaf boards --help.",
        );
    }
  },
};
