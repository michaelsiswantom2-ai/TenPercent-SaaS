import "server-only";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { company, contractor, project, release, retainageItem, type Company } from "@/db/schema";
import type { ImportRow } from "@/domain/csv";
import { todayIn } from "@/lib/dates";
import { recountProject } from "./accounting/sync";
import { addDefaultCloseout, dropTypedTotal } from "./contractors";
import { reconcileJob } from "./chase";
import { logActivity } from "./jobs";

export interface ImportCounts {
  contractorsAdded: number;
  jobsAdded: number;
  invoicesAdded: number;
  invoicesUpdated: number;
  paymentsAdded: number;
  paymentsUpdated: number;
  /** Rows whose invoice was already entered by hand or synced, so importing it would count it twice. */
  skipped: number;
}

const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const norm = (s: string) => s.trim().toLowerCase();

/** Saves parsed rows for one company. Running it again with the same rows changes nothing. */
export async function importRows(db: Db, co: Company, rows: ImportRow[]): Promise<ImportCounts> {
  const counts: ImportCounts = {
    contractorsAdded: 0,
    jobsAdded: 0,
    invoicesAdded: 0,
    invoicesUpdated: 0,
    paymentsAdded: 0,
    paymentsUpdated: 0,
    skipped: 0,
  };
  const today = todayIn(co.timezone);
  const changed = new Set<string>();
  const added = new Set<string>();
  const itemised = new Set<string>();

  await db.transaction(async (tx) => {
    // Two imports at once would each create the same jobs; make the second wait.
    await tx.select({ id: company.id }).from(company).where(eq(company.id, co.id)).for("no key update");

    const gcs = new Map((await tx.select().from(contractor).where(eq(contractor.companyId, co.id))).map((g) => [norm(g.name), g]));
    const jobs = new Map(
      (await tx.select().from(project).where(eq(project.companyId, co.id))).map((p) => [`${p.contractorId}|${norm(p.name)}`, p]),
    );
    const items = await tx.select().from(retainageItem).where(eq(retainageItem.companyId, co.id));
    const releases = await tx.select().from(release).where(eq(release.companyId, co.id));
    const imported = new Map(items.filter((i) => i.source === "csv").map((i) => [i.externalId, i]));
    const received = new Map(releases.filter((r) => r.source === "csv").map((r) => [r.externalId, r]));
    const occurrences = new Map<string, number>();

    for (const r of rows) {
      let gc = gcs.get(norm(r.gcName));
      if (!gc) {
        [gc] = await tx
          .insert(contractor)
          .values({ companyId: co.id, name: r.gcName, contactName: r.contactName, contactEmail: r.contactEmail })
          .returning();
        counts.contractorsAdded++;
      } else {
        const fill = {
          ...(!gc.contactName && r.contactName ? { contactName: r.contactName } : {}),
          ...(!gc.contactEmail && r.contactEmail ? { contactEmail: r.contactEmail } : {}),
        };
        if (Object.keys(fill).length) {
          [gc] = await tx.update(contractor).set(fill).where(and(eq(contractor.id, gc.id), eq(contractor.companyId, co.id))).returning();
          for (const p of jobs.values()) if (p.contractorId === gc.id) changed.add(p.id);
        }
      }
      gcs.set(norm(r.gcName), gc);

      const jobKey = `${gc.id}|${norm(r.jobName)}`;
      let job = jobs.get(jobKey);
      if (!job) {
        [job] = await tx
          .insert(project)
          .values({
            companyId: co.id,
            contractorId: gc.id,
            name: r.jobName,
            jobNumber: r.jobNumber,
            state: r.state,
            sector: r.sector ?? "private",
            completedOn: r.completedOn,
          })
          .returning();
        await addDefaultCloseout(tx, co.id, job.id);
        counts.jobsAdded++;
        added.add(job.id);
      } else {
        // Only fill blanks: what's on the job may have been corrected since the file was made.
        const fill = {
          ...(!job.jobNumber && r.jobNumber ? { jobNumber: r.jobNumber } : {}),
          ...(!job.completedOn && r.completedOn ? { completedOn: r.completedOn } : {}),
        };
        if (Object.keys(fill).length) {
          [job] = await tx.update(project).set(fill).where(and(eq(project.id, job.id), eq(project.companyId, co.id))).returning();
          changed.add(job.id);
        }
      }
      jobs.set(jobKey, job);
      const projectId = job.id;

      const number = r.invoiceNumber ? norm(r.invoiceNumber) : null;
      const content = [r.invoicedOn, r.billedCents ?? 0, r.retainedCents] as const;
      let occurrence = 0;
      if (!number) {
        const key = JSON.stringify([projectId, ...content]);
        occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
      }
      const externalId = number ? hash(projectId, number) : hash(projectId, ...content, occurrence);

      const elsewhere = items.filter(
        (i) =>
          i.projectId === projectId &&
          i.source !== "csv" &&
          (number
            ? i.invoiceNumber !== null && norm(i.invoiceNumber) === number
            : i.invoicedOn === r.invoicedOn && i.billedCents === (r.billedCents ?? 0) && i.retainedCents === r.retainedCents),
      ).length;
      if (number ? elsewhere > 0 : occurrence <= elsewhere) {
        counts.skipped++;
        continue;
      }

      const item = imported.get(externalId);
      if (!item) {
        // A line that only reports money received has no invoice to add.
        if (r.retainedCents > 0 || r.billedCents || number) {
          await tx.insert(retainageItem).values({
            companyId: co.id,
            projectId,
            invoiceNumber: r.invoiceNumber,
            invoicedOn: r.invoicedOn,
            billedCents: r.billedCents ?? 0,
            retainedCents: r.retainedCents,
            source: "csv",
            externalId,
          });
          counts.invoicesAdded++;
          if (r.retainedCents > 0 && !added.has(projectId)) itemised.add(projectId);
          changed.add(projectId);
        }
      } else {
        const next = {
          retainedCents: r.retainedCents,
          billedCents: r.billedCents ?? item.billedCents,
          invoicedOn: r.invoicedOn ?? item.invoicedOn,
        };
        if (next.retainedCents !== item.retainedCents || next.billedCents !== item.billedCents || next.invoicedOn !== item.invoicedOn) {
          await tx.update(retainageItem).set(next).where(and(eq(retainageItem.id, item.id), eq(retainageItem.companyId, co.id)));
          counts.invoicesUpdated++;
          changed.add(projectId);
        }
      }

      // A blank cell says nothing about money received; an explicit 0 withdraws it.
      if (r.receivedCents === null) continue;
      const payment = received.get(externalId);
      if (!payment) {
        if (r.receivedCents === 0) continue;
        await tx.insert(release).values({
          companyId: co.id,
          projectId,
          amountCents: r.receivedCents,
          receivedOn: job.completedOn ?? today,
          note: "Imported from a file",
          source: "csv",
          externalId,
        });
        counts.paymentsAdded++;
        changed.add(projectId);
      } else if (payment.amountCents !== r.receivedCents) {
        const mine = and(eq(release.id, payment.id), eq(release.companyId, co.id));
        if (r.receivedCents === 0) await tx.delete(release).where(mine);
        else await tx.update(release).set({ amountCents: r.receivedCents }).where(mine);
        counts.paymentsUpdated++;
        changed.add(projectId);
      }
    }

    for (const projectId of itemised) await dropTypedTotal(tx, co.id, projectId);
    // QuickBooks may hold the same invoices and payments; count them against what the file brought.
    for (const projectId of new Set([...itemised, ...changed])) await recountProject(tx, co.id, projectId);
    for (const projectId of new Set([...added, ...changed])) {
      await logActivity(tx, co.id, projectId, added.has(projectId) ? "Added from an imported file" : "Updated from an imported file");
    }
  });

  // Unsent emails quote the old numbers, so draft them again. Untouched jobs keep theirs.
  const chasing = new Set(
    (await db.select({ id: project.id, chaseState: project.chaseState }).from(project).where(eq(project.companyId, co.id)))
      .filter((p) => p.chaseState !== "off")
      .map((p) => p.id),
  );
  for (const projectId of changed) {
    if (!added.has(projectId) && chasing.has(projectId)) await reconcileJob(db, co, projectId, { redraft: true });
  }
  return counts;
}
