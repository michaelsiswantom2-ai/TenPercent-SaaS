import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { projectFile } from "@/db/schema";
import { requireCompany } from "@/server/session";

export async function GET(_: Request, { params }: { params: Promise<{ id: string; fileId: string }> }) {
  const co = await requireCompany();
  const { id, fileId } = await params;
  const [f] = await getDb()
    .select()
    .from(projectFile)
    .where(and(eq(projectFile.id, fileId), eq(projectFile.projectId, id), eq(projectFile.companyId, co.id)));
  if (!f) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(f.content), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${f.name}"`,
      "cache-control": "private, no-store",
    },
  });
}
