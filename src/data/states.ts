import type { StateRule } from "./state-rule";
import { stateRules } from "./states/index";

const byCode = new Map(stateRules.map((r) => [r.code, r]));

export const getStateRule = (code: string): StateRule | null => byCode.get(code.toUpperCase()) ?? null;
export const allStateRules = (): StateRule[] => [...stateRules].sort((a, b) => a.name.localeCompare(b.name));
export const stateSlug = (r: { name: string }) => r.name.toLowerCase().replace(/[^a-z]+/g, "-");
export const getStateBySlug = (slug: string) => stateRules.find((r) => stateSlug(r) === slug) ?? null;
