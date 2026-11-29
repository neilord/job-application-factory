import { z } from "zod";
import { isCountryCode } from "../geography/countries.js";
import { isLanguageCode } from "./language.js";

const text = z.string().trim().min(1);
const country = z
  .string()
  .regex(/^[A-Z]{2}$/, "Expected a two-letter uppercase country code");
const workMode = z.enum(["remote", "hybrid", "onsite"]);
const languageCode = z
  .string()
  .refine(isLanguageCode, "Expected a lowercase ISO 639-1 code");
export const seniorityLevels = [
  "intern",
  "junior",
  "mid",
  "senior",
  "staff",
  "principal",
  "lead",
  "manager",
  "director",
  "executive",
] as const;
const sensitiveCategory = z.enum(["diversity", "salary_history"]);

export const profileSchema = z.strictObject({
  identity: z.strictObject({ name: text, email: z.email(), phone: text }),
  location: z.strictObject({ city: text, country, region: text.optional() }),
  links: z.record(text, z.url()),
  work_authorization: z.record(
    country,
    z.strictObject({
      authorized: z.boolean(),
      requires_sponsorship: z.boolean(),
    }),
  ),
  availability: z.strictObject({
    notice_days: z.int().nonnegative().nullable(),
    start_date: z.iso.date().nullable(),
    willing_to_relocate: z.boolean(),
    work_modes: z.array(workMode),
  }),
  security_clearances: z.array(text).default([]),
  primary_language: languageCode.optional(),
  languages: z.array(z.strictObject({ language: text, level: text })),
  education: z.array(
    z.strictObject({
      institution: text,
      qualification: text,
      field: text.optional(),
      graduation_year: z.int().positive().optional(),
    }),
  ),
  experience_claims: z.array(z.strictObject({ claim: text, evidence: text })),
  // Core technologies, domains and credentials the CV evidences. The agent
  // fit review compares mandatory posting requirements against them.
  skills: z
    .array(text.max(120))
    .max(200)
    .default([])
    .superRefine((skills, context) => {
      const seen = new Set<string>();
      for (const [index, skill] of skills.entries()) {
        const key = skill.toLowerCase();
        if (seen.has(key))
          context.addIssue({
            code: "custom",
            path: [index],
            message: "Skills must be unique (case-insensitive).",
          });
        seen.add(key);
      }
    }),
  salary: z.strictObject({
    expectations: z.record(
      text,
      z
        .strictObject({
          currency: z.string().regex(/^[A-Z]{3}$/),
          min: z.number().nonnegative(),
          max: z.number().nonnegative().optional(),
          period: z.enum(["annual", "monthly", "hourly"]),
        })
        .refine(({ min, max }) => max === undefined || min <= max, {
          path: ["max"],
          message: "Must be greater than or equal to min",
        }),
    ),
    current_salary_policy: z.enum(["decline", "disclose"]),
  }),
  canonical_cv_source: text,
  about_me: z.string(),
});

export const answersSchema = z
  .strictObject({
    sensitive: z
      .strictObject({
        opt_in: z.array(sensitiveCategory).default([]),
        decline_answer: text.default("Decline to answer"),
      })
      .default({ opt_in: [], decline_answer: "Decline to answer" }),
    answers: z.array(
      z.strictObject({
        match: z.array(text).min(1),
        scope: z
          .strictObject({
            company: text.nullable().default(null),
            country: country.nullable().default(null),
          })
          .default({ company: null, country: null }),
        type: text,
        answer: z.json(),
        source: text,
        grounding: text,
        sensitive_category: sensitiveCategory.nullable().default(null),
      }),
    ),
  })
  .superRefine(({ answers, sensitive }, context) => {
    for (const [index, answer] of answers.entries()) {
      if (
        answer.sensitive_category !== null &&
        !sensitive.opt_in.includes(answer.sensitive_category)
      ) {
        context.addIssue({
          code: "custom",
          path: ["answers", index, "sensitive_category"],
          message:
            "Sensitive standing answers require the corresponding opt-in",
        });
      }
    }
  });

export const workerAgentSchema = z.enum(["codex", "claude"]);
export const workerEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);
export const workersSchema = z.strictObject({
  agent: workerAgentSchema.default("codex"),
  model: text.nullable().default(null),
  effort: text.nullable().default(null),
  count: z.int().positive().default(1),
  permission: z.enum(["safe", "scoped", "unattended"]).default("scoped"),
  poll_seconds: z.int().positive().max(3600).default(15),
  usage_backoff_minutes: z.int().positive().max(525600).default(180),
  rate_limit_hold_minutes: z.int().nonnegative().max(525600).default(30),
  awaiting_code_retry_minutes: z.int().positive().max(525600).default(30),
  awaiting_code_max_retries: z.int().nonnegative().default(2),
  drain_grace_minutes: z.int().nonnegative().max(525600).default(10),
  log_transcripts: z.boolean().default(false),
  max_pages: z.int().positive().default(45),
});

const screeningSchema = z.strictObject({
  non_english: z.enum(["agent", "queue", "park"]).default("agent"),
  fit_review: z.enum(["agent", "off"]).default("agent"),
  unknown_sponsorship: z.enum(["queue", "park"]).default("queue"),
  agent_batch_size: z.int().min(1).max(25).default(10),
  agent_limit: z.int().nonnegative().nullable().default(50),
  seniority_terms: z
    .partialRecord(z.enum(seniorityLevels), z.array(text))
    .default({}),
  clearance_terms: z.array(text).default([]),
});

export const preferencesSchema = z.strictObject({
  role_families: z.array(
    z.strictObject({
      name: text,
      titles: z.array(text).min(1),
      synonyms: z.array(text),
      cv_variant: text,
    }),
  ),
  cv_language_variants: z.record(languageCode, text).default({}),
  writing: z
    .strictObject({
      answer_language: z.enum(["posting", "profile"]).default("posting"),
    })
    .prefault({}),
  exclusions: z.strictObject({
    titles: z.array(text),
    companies: z.array(text),
    specialties: z.array(text),
  }),
  geographies: z.array(text),
  geography_aliases: z
    .record(
      text,
      z.array(
        country.refine(
          isCountryCode,
          "Expected a current ISO 3166-1 alpha-2 code",
        ),
      ),
    )
    .default({}),
  remote_geographies: z.array(text).nullable().default(null),
  geography_mode: z.enum(["rank", "require"]).default("rank"),
  allow_unmatched_roles: z.boolean().default(false),
  work_modes: z.array(workMode),
  seniority: z.strictObject({
    min: z.enum(seniorityLevels).nullable(),
    max: z.enum(seniorityLevels).nullable(),
  }),
  max_years_required: z.int().nonnegative().nullable(),
  screening: screeningSchema.prefault({}),
  ranking_weights: z.strictObject({
    role_family: z.number().optional(),
    geography: z.number().optional(),
    work_mode: z.number().optional(),
    stack: z.number().optional(),
    domain: z.number().optional(),
    favorite: z.number().optional(),
    freshness: z.number().optional(),
  }),
  ranking_terms: z
    .strictObject({
      stack: z.array(text).default([]),
      domain: z.array(text).default([]),
    })
    .default({ stack: [], domain: [] }),
  favorites: z.array(text),
  caps: z
    .strictObject({
      per_company: z.int().nonnegative().default(3),
      daily: z.int().nonnegative().nullable().default(null),
    })
    .default({ per_company: 3, daily: null }),
  workers: workersSchema.prefault({}),
  email: z.discriminatedUnion("enabled", [
    z.strictObject({ enabled: z.literal(false), provider: text.nullable() }),
    z.strictObject({ enabled: z.literal(true), provider: text }),
  ]),
});

export type ProfileConfig = z.output<typeof profileSchema>;
export type AnswersConfig = z.output<typeof answersSchema>;
export type PreferencesConfig = z.output<typeof preferencesSchema>;
