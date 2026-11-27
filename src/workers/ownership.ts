import type { ClaimOwner } from "../store/types.js";

export const claimOwnerOptions = {
  "claim-token": { type: "string" },
  worker: { type: "string" },
} as const;

export function claimOwner(values: {
  "claim-token"?: string | undefined;
  worker?: string | undefined;
}): ClaimOwner {
  if (values["claim-token"] !== undefined)
    return { claim_token: values["claim-token"] };
  if (values.worker !== undefined) return { worker: values.worker };
  return {
    claim_token: process.env.JAF_CLAIM_TOKEN || undefined,
    worker: process.env.JAF_WORKER,
  };
}

export const claimOwnerHelp =
  "[--claim-token <token> | --worker <name>] (or JAF_CLAIM_TOKEN / JAF_WORKER)";
