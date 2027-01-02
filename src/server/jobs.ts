import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { getStateRule } from "@/data/states";
import type { Db } from "@/db";
import {
  activity,
  chaseMessage,
  closeoutItem,
  contractor,
  project,
  projectFile,
  release,
  retainageItem,
  type Contractor,
  type Project,
} from "@/db/schema";
import { jobTiming, type JobTiming } from "@/domain/timing";
import type { Ymd } from "@/lib/dates";

export interface JobRow {
  job: Project;
  gc: Contractor;
  retainedCents: number;
  releasedCents: number;
  outstandingCents: number;
  lastReleaseOn: Ymd | null;
  timing: JobTiming;
  /** Who chase emails go to. */
  to: { name: string | null; email: string | null };
  status: "working" | "owed" | "paid" | "closed";
}

const sumRetained = sql<string>`(select coalesce(sum(${retainageItem.retainedCents}), 0) from ${retainageItem} where ${retainageItem.projectId} = ${project.id})`;
const sumReleased = sql<string>`(select coalesce(sum(${release.amountCents}), 0) from ${release} where ${release.projectId} = ${project.id})`;
const lastRelease = sql<string | null>`(select max(${release.receivedOn})::text from ${release} where ${release.projectId} = ${project.id})`;

/** Jobs with their money and timing worked out. Pass `projectId` for one. */
export async function listJobs(db: Db, companyId: string, projectId?: string): Promise<JobRow[]> {
  const rows = await db
    .select({ job: project, gc: contractor, retained: sumRetained, released: sumReleased, lastReleaseOn: lastRelease })
    .from(project)
    .innerJoin(contractor, eq(contractor.id, project.contractorId))
    .where(and(eq(project.companyId, companyId), projectId ? eq(project.id, projectId) : undefined))
    .orderBy(asc(project.completedOn), asc(project.name));
  return rows.map(({ job, gc, retained, released, lastReleaseOn }) => {
    const retainedCents = Number(retained);
    const releasedCents = Number(released);
    const outstandingCents = Math.max(0, retainedCents - releasedCents);
    return {
      job,
      gc,
      retainedCents,
      releasedCents,
      outstandingCents,
      lastReleaseOn,
      timing: jobTiming(job, getStateRule(job.state)),
      to: job.contactEmail
        ? { name: job.contactName, email: job.contactEmail }
        : { name: gc.contactName, email: gc.contactEmail },
      status: job.closedAt ? "closed" : retainedCents > 0 && outstandingCents === 0 ? "paid" : job.completedOn ? "owed" : "working",
    };
  });
}

export async function getJob(db: Db, companyId: string, projectId: string): Promise<JobRow | null> {
  return (await listJobs(db, companyId, projectId))[0] ?? null;
}

/** Everything the job page shows besides the JobRow. Check ownership with getJob first. */
export async function getJobDetail(db: Db, companyId: string, projectId: string) {
  const mine = <T extends { companyId: typeof project.companyId; projectId: typeof project.id }>(t: T) =>
    and(eq(t.companyId, companyId), eq(t.projectId, projectId));
  const [items, releases, closeout, files, messages, log] = await Promise.all([
    db.select().from(retainageItem).where(mine(retainageItem as never)).orderBy(asc(retainageItem.invoicedOn), asc(retainageItem.createdAt)),
    db.select().from(release).where(mine(release as never)).orderBy(desc(release.receivedOn)),
    db.select().from(closeoutItem).where(mine(closeoutItem as never)).orderBy(asc(closeoutItem.sort)),
    db
      .select({ id: projectFile.id, name: projectFile.name, sizeBytes: projectFile.sizeBytes })
      .from(projectFile)
      .where(mine(projectFile as never))
      .orderBy(asc(projectFile.createdAt)),
    db.select().from(chaseMessage).where(mine(chaseMessage as never)).orderBy(asc(chaseMessage.step), asc(chaseMessage.createdAt)),
    db.select().from(activity).where(mine(activity as never)).orderBy(desc(activity.createdAt)).limit(50),
  ]);
  return { items, releases, closeout, files, messages, log };
}

export async function logActivity(db: Db, companyId: string, projectId: string | null, text: string) {
  await db.insert(activity).values({ companyId, projectId, text });
}
