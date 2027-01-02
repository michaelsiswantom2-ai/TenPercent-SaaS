import { allStateRules } from "./states";

/** For state pickers. */
export const US_STATES = allStateRules().map((r) => ({ code: r.code, name: r.name }));
