import type { AnswerInput, JsonValue } from "../store/types.js";

const redacted = "[redacted verification data]";
const qualifier =
  /(?:e[-_ ]?mail|security|verification|confirmation|access|authentication|one[-_ ]?time|log[-_ ]?in|sign[-_ ]?in|2fa|mfa)[-_ ]*/
    .source;
const credential = `(?:${qualifier}(?:code|token|pin|password)|otp|passcode)`;
const secretField = new RegExp(
  `\\b(?:${credential}|${qualifier}(?:link|url)|code.{0,48}(?:sent|received|emailed|from).{0,32}(?:e[- ]?mail|inbox)|verify your e[- ]?mail)\\b`,
  "i",
);
const separator =
  /["'`]*(?:[ \t]*(?:(?:is|was)\b(?:[ \t]*[:=])?|[:=])[ \t]*|[ \t]+(?=["'`*]*\d))/
    .source;
const secretValue =
  /["'`*]*[\p{L}\p{N}#%+/_.=-][^\s"'<>;,`*)]*(?:[ -]\d{2,4}\b)?["'`*]*/u.source;
const quotedValue =
  /"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|`(?:\\[^\r\n]|[^`\\\r\n])*`/
    .source;
const labeledSecret = new RegExp(
  `(\\b(?:${credential}|(?:your|the|use|enter|paste) (?:\\d[- ]digit )?code)\\b${separator})(?:${quotedValue}|${secretValue})`,
  "giu",
);
const assignment = /["'`]*[ \t]*[:=][ \t]*/.source;
// Try each identifier once and match a bounded suffix before the assignment.
const assignedSecret = new RegExp(
  `((?<![\\w.-])(?:[\\w.-]*[_-])?(?:token|password|secret|api[-_ ]key(?:[ \\t]+provided)?)\\b${assignment})(?!\\[redacted verification data\\])(?:${quotedValue}|[^\\s"'<>;,\\x60]+)`,
  "gi",
);
const cookieHeader = new RegExp(
  `(\\b(?:set-cookie|cookie)\\b${assignment})(?:${quotedValue}|[^\\r\\n]+)`,
  "gi",
);
const providerKey =
  /(?<![a-zA-Z\d])(?:sk-(?:ant-)?[\w-]{6,}|ghp_[\w-]{6,}|xox[bp]-[\w-]{6,}|AKIA[A-Z0-9]{16}\b)/g;
const urlPattern = /https?:\/\/[^\s<>"'`()[\]]+/gi;
const verificationPath =
  /(?:^|[/._-])(?:verify(?:email|account)?|verification|confirm(?:email|account)?|confirmation|activat(?:e|ion)|authenticate|otp|token|magic[-_]?link|sign[-_]?in|reset)(?:[/._-]|$)/i;
const publicPostingParams = new Set(["gh_jid", "job_id", "jobId", "id"]);

function publicUrl(raw: string, posting = false): string {
  const url = URL.parse(raw);
  if (!url || !/^https?:$/.test(url.protocol)) return redacted;

  // Check decoded paths so encoded verification endpoints are caught too.
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return redacted;
  }
  if (verificationPath.test(path) || verificationPath.test(url.hostname))
    return redacted;
  const query = new URLSearchParams();
  if (posting) {
    for (const [key, value] of url.searchParams) {
      if (publicPostingParams.has(key) && /^[a-z\d_-]{1,80}$/i.test(value))
        query.append(key, value);
    }
  }
  url.username = "";
  url.password = "";
  url.search = query.toString();
  url.hash = "";
  return url.href;
}

export function scrubText(text: string): string {
  return text
    .replace(
      /(\b(?:proxy-)?authorization["'`]*[ \t]*[:=][ \t]*(?:["'`]+[ \t]*)?(?:bearer|basic)[ \t]+)[^\s"'`,;]+/gi,
      (_, label) => `${label}${redacted}`,
    )
    .replace(cookieHeader, (_, label) => `${label}${redacted}`)
    .replace(
      /^(?=.*https?:\/\/).*(?:\b(?:e[-_ ]?mail|security|verification|confirmation|activation|one[-_ ]?time|magic)[-_ ]*(?:link|url)\b|\b(?:verify|confirm) your (?:e-mail|email|account)\b).*$/gim,
      redacted,
    )
    .replace(labeledSecret, (_, label) => `${label}${redacted}`)
    .replace(assignedSecret, (_, label) => `${label}${redacted}`)
    .replace(urlPattern, (url) =>
      url.search(providerKey) === -1 ? publicUrl(url) : redacted,
    )
    .replace(providerKey, redacted)
    .replace(
      /\b((?:\d[ -]?){4,10})(?=\s+(?:is|was) your (?:[\w-]+ ){0,2}(?:code|passcode)\b)/gi,
      redacted,
    );
}

export function postingUrl(url: string): string {
  return publicUrl(url, true);
}

export function confirmationEvidence(text: string): string {
  return scrubText(text.replace(urlPattern, redacted)).replace(
    /^[ \t]*(?:\d[ -]?){4,10}[ \t]*$/gm,
    redacted,
  );
}

function scrubValue(value: JsonValue): JsonValue {
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        scrubText(key),
        secretName(key) ? redacted : scrubValue(nested),
      ]),
    );
  return value;
}

function secretName(value: string): boolean {
  const name = value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim();
  return /^(?:token|password|pin)$/i.test(name) || secretField.test(name);
}

export function scrubAnswer({
  question,
  answer,
  field_type,
}: AnswerInput): AnswerInput {
  const secret = secretName(question) || secretName(field_type);
  return {
    question: scrubText(question),
    answer: secret ? redacted : scrubValue(answer),
    field_type: scrubText(field_type),
  };
}
