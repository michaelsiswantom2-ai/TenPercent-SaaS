import type { Metadata } from "next";
import Link from "next/link";
import { allStateRules, stateSlug } from "@/data/states";
import styles from "../prose.module.css";

export const metadata: Metadata = {
  title: "Retainage guides for subcontractors",
  description:
    "How to collect retainage, a free release letter template, and state-by-state retainage and deadline rules for subcontractors.",
  alternates: { canonical: "/guides" },
};

export default function GuidesPage() {
  const rules = allStateRules();
  return (
    <div className={`narrow stack ${styles.prose}`}>
      <h1>Retainage guides for subcontractors</h1>
      <p>Plain help for getting the money held back on your finished jobs. These guides are not legal advice.</p>

      <h2>Start here</h2>
      <ul>
        <li>
          <Link href="/guides/how-to-collect-retainage">How to collect retainage</Link>
        </li>
        <li>
          <Link href="/guides/retainage-release-letter">Retainage release letter template</Link>
        </li>
      </ul>

      <h2>State rules</h2>
      <p>
        Pick the state the job is in.
        {rules.length < 50 ? " States that aren't listed aren't covered yet." : ""}
      </p>
      <ul>
        {rules.map((r) => (
          <li key={r.code}>
            <Link href={`/guides/${stateSlug(r)}`}>{r.name}</Link>
            {r.confidence === "low" ? <span className="muted small"> (incomplete, not confirmed)</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
