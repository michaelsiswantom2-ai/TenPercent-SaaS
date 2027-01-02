import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { US_STATES } from "@/data/us-states";
import { getDb } from "@/db";
import { contractor } from "@/db/schema";
import { createJob } from "@/server/job-actions";
import { requireCompany } from "@/server/session";
import { ActionForm, Field, Submit } from "@/ui/form";

export const metadata: Metadata = { title: "Add a job" };

export default async function NewJob() {
  const co = await requireCompany();
  const gcs = await getDb().select({ name: contractor.name }).from(contractor).where(eq(contractor.companyId, co.id));
  return (
    <div className="stack">
      <h1>Add a job</h1>
      <ActionForm action={createJob}>
        <Field label="Job name">
          <input name="name" required maxLength={160} placeholder="Mill Street Clinic, electrical" />
        </Field>
        <Field label="General contractor">
          <input name="gcName" required maxLength={160} list="gcs" autoComplete="off" />
        </Field>
        <datalist id="gcs">{gcs.map((g) => <option key={g.name} value={g.name} />)}</datalist>
        <div className="pair">
          <Field label="GC contact (optional)" hint="Usually the project manager or accounts payable.">
            <input name="contactName" maxLength={120} />
          </Field>
          <Field label="Their email (optional)" hint="Needed before you can send anything.">
            <input name="contactEmail" type="email" />
          </Field>
        </div>
        <div className="pair">
          <Field label="Retainage held" hint="The total so far. You can split it by invoice later.">
            <input name="retained" required inputMode="decimal" placeholder="$12,500" />
          </Field>
          <Field label="Job number (optional)">
            <input name="jobNumber" maxLength={60} />
          </Field>
        </div>
        <div className="pair">
          <Field label="State the job is in">
            <select name="state" required defaultValue="">
              <option value="" disabled>Choose a state</option>
              {US_STATES.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}
            </select>
          </Field>
          <Field label="Who owns the project?">
            <select name="sector">
              <option value="private">A private owner</option>
              <option value="public">A city, county, state or school</option>
            </select>
          </Field>
        </div>
        <div className="pair">
          <Field label="Last day you worked on it" hint="Lien and bond deadlines usually count from this day. Leave it blank if you're still working.">
            <input name="completedOn" type="date" />
          </Field>
          <Field label="Release date in your subcontract (optional)" hint="If your contract gives one, it's used instead of our estimate.">
            <input name="contractReleaseOn" type="date" />
          </Field>
        </div>
        <div><Submit>Add job</Submit></div>
      </ActionForm>
    </div>
  );
}
