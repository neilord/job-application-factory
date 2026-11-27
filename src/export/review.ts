import { isDeepStrictEqual } from "node:util";
import type { AnswersConfig, ProfileConfig } from "../config/index.js";
import { normalizeCompany, normalizeIdentity } from "../store/identity.js";
import type { AnswerInput, JsonValue } from "../store/types.js";
import { scrubAnswer, scrubText } from "./privacy.js";

export function answerText(value: JsonValue): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function words(text: string): string {
  return normalizeIdentity(text)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function contains(text: string, phrase: string): boolean {
  const normalized = words(phrase);
  return Boolean(normalized) && ` ${words(text)} `.includes(` ${normalized} `);
}

const distinctWords = new Set([
  "about",
  "after",
  "also",
  "been",
  "from",
  "have",
  "into",
  "that",
  "their",
  "them",
  "these",
  "they",
  "this",
  "using",
  "were",
  "when",
  "where",
  "which",
  "with",
  "worked",
  "would",
  "your",
]);

function citesClaim(text: string, claim: string) {
  if (contains(text, claim)) return true;
  const answer = new Set(words(text).split(" "));
  const terms = [...new Set(words(claim).split(" "))].filter(
    (term) => term.length >= 4 && !distinctWords.has(term),
  );
  // A paraphrase is a review candidate when it retains several distinctive terms.
  return (
    terms.length >= 3 &&
    terms.filter((term) => answer.has(term)).length >=
      Math.max(3, terms.length - 1)
  );
}

const spelledQuantity =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen|double|triple|half|quarter)\b/i;
const measure =
  /\b(?:percent|years?|months?|weeks?|days?|hours?|minutes?|times|projects?|people|engineers?|customers?|users?|teams?|reports?|dollars?|euros?|releases?|clients?)\b/i;

export function claimsToReview(
  answers: AnswerInput[],
  company: string,
  profile: ProfileConfig | undefined,
  standingAnswers: AnswersConfig | undefined,
) {
  return answers.flatMap((item, index) => {
    const answer = answerText(item.answer);
    const standing =
      standingAnswers?.answers.filter(
        (entry) =>
          (!entry.scope.company ||
            normalizeCompany(entry.scope.company) === company) &&
          isDeepStrictEqual(
            item.answer,
            scrubAnswer({ ...item, answer: entry.answer }).answer,
          ) &&
          entry.match.some((pattern) => contains(item.question, pattern)),
      ) ?? [];
    const experience =
      profile?.experience_claims.filter(
        ({ claim }) =>
          citesClaim(answer, scrubText(claim)) ||
          standing.some(({ grounding }) =>
            citesClaim(scrubText(grounding), scrubText(claim)),
          ),
      ) ?? [];
    const grounding = standing.filter(({ source, grounding }) =>
      /experience[ _.-]*claims?|work experience|portfolio|projects?/i.test(
        `${source} ${grounding}`,
      ),
    );
    const quantitative = answer.split(/\n+|(?<=[.!?])\s+/).filter((line) => {
      const text = line.replace(/https?:\/\/\S+/gi, "");
      return (
        /\d/.test(text) || (spelledQuantity.test(text) && measure.test(text))
      );
    });
    return experience.length || grounding.length || quantitative.length
      ? [{ index, experience, grounding, quantitative }]
      : [];
  });
}

const topics: [string, RegExp][] = [
  [
    "start date",
    /\b(?:start date|when (?:can|could|would|are)\b.{0,45}\bstart|available to start|availability to start|commence)\b/,
  ],
  ["notice period", /\b(?:notice period|how much notice|weeks? of notice)\b/],
  [
    "salary history",
    /\b(?:current|previous|last|prior)\b.{0,24}\b(?:salary|compensation|pay)\b|\bsalary history\b/,
  ],
  ["salary expectations", /\b(?:salary|compensation|pay|desired wage)\b/],
  ["sponsorship", /\bsponsorship\b/],
  ["work authorization", /\b(?:authori[sz](?:ed|ation)|right to work)\b/],
  ["relocation", /\brelocat(?:e|ion|ing)\b/],
];

function topic(question: string): string | undefined {
  return topics.find(([, pattern]) => pattern.test(question))?.[0];
}

export function answerDifferences(
  current: AnswerInput[],
  other: AnswerInput[],
) {
  const currentQuestions = current.map(({ question }) => words(question));
  const otherQuestions = other.map(({ question }) => words(question));
  const matches = new Map<number, number>();
  for (const [index, question] of currentQuestions.entries()) {
    const match = otherQuestions.findIndex(
      (candidate, otherIndex) =>
        candidate === question && ![...matches.values()].includes(otherIndex),
    );
    if (match !== -1) matches.set(index, match);
  }
  for (const [index, question] of currentQuestions.entries()) {
    if (matches.has(index)) continue;
    const category = topic(question);
    if (
      !category ||
      currentQuestions.filter((value) => topic(value) === category).length !== 1
    )
      continue;
    const candidates = otherQuestions.flatMap((value, otherIndex) =>
      topic(value) === category ? [otherIndex] : [],
    );
    const match = candidates[0];
    if (
      candidates.length === 1 &&
      match !== undefined &&
      ![...matches.values()].includes(match)
    )
      matches.set(index, match);
  }
  return [...matches]
    .sort(([left], [right]) => left - right)
    .flatMap(([index, match]) => {
      const left = current[index];
      const right = other[match];
      return left && right && !isDeepStrictEqual(left.answer, right.answer)
        ? [
            {
              label: topic(words(left.question)) ?? left.question,
              current: left.answer,
              other: right.answer,
            },
          ]
        : [];
    });
}
