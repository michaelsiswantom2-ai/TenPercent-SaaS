import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { stateRuleSchema } from "../src/data/state-rule";

const dir = path.join(process.cwd(), "src/data/states");
const only = process.argv.slice(2).map((c) => c.toUpperCase());
let bad = 0;
let seen = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const code = file.replace(".json", "");
  if (only.length && !only.includes(code)) continue;
  seen++;
  const problems: string[] = [];
  try {
    const parsed = stateRuleSchema.safeParse(JSON.parse(readFileSync(path.join(dir, file), "utf8")));
    if (!parsed.success) problems.push(...parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
    else {
      const r = parsed.data;
      if (r.code !== code) problems.push(`code ${r.code} does not match file name`);
      for (const k of ["lien", "bondClaim"] as const) {
        if (r[k].days && r[k].months) problems.push(`${k}: set days or months, not both`);
        // Texas was once stored as 2 days instead of 2 months. No state gives less than 30 days or more than 2 years.
        const { days, months } = r[k];
        if (days && (days < 30 || days > 730)) problems.push(`${k}: ${days} days looks like the wrong unit`);
        if (months && months > 24) problems.push(`${k}: ${months} months looks like the wrong unit`);
        if ((r[k].days || r[k].months) && !r[k].trigger) problems.push(`${k}: needs a trigger`);
      }
      for (const k of ["private", "public"] as const) {
        if (r[k].releaseDays !== null && !r[k].releaseTrigger) problems.push(`${k}: releaseDays needs releaseTrigger`);
      }
    }
  } catch (e) {
    problems.push(String(e));
  }
  if (problems.length) {
    bad++;
    console.log(`${file}\n  ${problems.join("\n  ")}`);
  }
}
console.log(`${seen} checked, ${bad} with problems`);
process.exit(bad || (only.length && seen < only.length) ? 1 : 0);
