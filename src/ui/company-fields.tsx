import type { Company } from "@/db/schema";
import { US_TIMEZONES } from "@/server/company";
import { Field } from "./form";

export function CompanyFields({ company }: { company?: Company }) {
  return (
    <>
      <Field label="Company name">
        <input name="name" required maxLength={120} autoComplete="organization" defaultValue={company?.name} />
      </Field>
      <Field label="Your name" hint="Requests are signed with this name.">
        <input name="senderName" required maxLength={80} autoComplete="name" defaultValue={company?.senderName} />
      </Field>
      <div className="pair">
        <Field label="Phone (optional)">
          <input name="phone" type="tel" maxLength={40} autoComplete="tel" defaultValue={company?.phone ?? ""} />
        </Field>
        <Field label="Time zone">
          <select name="timezone" defaultValue={company?.timezone ?? "America/Chicago"}>
            {Object.entries(US_TIMEZONES).map(([id, label]) => (
              <option key={id} value={id}>{label}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Business address (optional)" hint="Shown at the bottom of each request.">
        <input name="address" maxLength={200} autoComplete="street-address" defaultValue={company?.address ?? ""} />
      </Field>
    </>
  );
}
