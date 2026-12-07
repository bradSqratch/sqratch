import { NextResponse } from "next/server";
import { getAdminContext } from "@/lib/admin-auth";
import { getAdminOperationsReport, type AdminOperationsReport } from "@/lib/admin-operations";

/**
 * `GET /api/admin/operations` (P40): read-only backlog and health summary for
 * superadmins. Aggregates only: no customer personal data, no writes.
 */
export const dynamic = "force-dynamic";

export type AdminOperationsRouteDeps = {
  getContext(): Promise<{ userId: string; role: "ADMIN" } | null>;
  getReport(now: Date): Promise<AdminOperationsReport>;
};

const DEFAULT_DEPS: AdminOperationsRouteDeps = {
  getContext: getAdminContext,
  getReport: (now) => getAdminOperationsReport(now),
};

export async function GET() {
  return adminOperationsGetImpl();
}

export async function adminOperationsGetImpl(overrides: Partial<AdminOperationsRouteDeps> = {}) {
  const deps = { ...DEFAULT_DEPS, ...overrides };
  try {
    const context = await deps.getContext();
    if (!context) {
      return NextResponse.json({ error: "Admins only." }, { status: 403 });
    }
    const report = await deps.getReport(new Date());
    return NextResponse.json({ data: report }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[admin/operations][GET] Error:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Failed to load operations summary." }, { status: 500 });
  }
}
