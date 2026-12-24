/**
 * The ordered values of a persona, apart from schema.ts so that the web pages can draw them
 * without loading the schema library, which their security policy blocks in part.
 */
export const ADOPTION = ["innovator", "early-adopter", "early-majority", "late-majority", "laggard"] as const;
export const CATEGORY_USAGE = ["light", "medium", "heavy"] as const;
export const PURCHASE_RHYTHM = ["routine", "occasional", "one-off"] as const;
export const BUDGET_LEVEL = ["tight", "comfortable", "ample", "unknown"] as const;
