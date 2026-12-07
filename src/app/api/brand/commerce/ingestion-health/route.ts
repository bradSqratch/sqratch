import { NextResponse } from "next/server";
import {
  getBrandContextFailure,
  getBrandManagementContext,
  type BrandAdminContext,
} from "@/lib/brand-auth";
import { getActiveCommerceConnectionAnyProvider } from "@/lib/commerce/connection-service";
import { getBrandIngestionHealth, type BrandIngestionHealth } from "@/lib/admin-operations";

/**
 * `GET /api/brand/commerce/ingestion-health` (P40): ingestion lag and
 * attribution coverage over the brand's most recent orders on its active
 * connection. `brandId` comes from the authenticated context only. Read-only;
 * timestamps and counts, never customer data.
 */
export type BrandIngestionHealthDeps = {
  getContext(): Promise<BrandAdminContext | null>;
  getConnection(brandId: string): Promise<{ id: string } | null>;
  getHealth(brandId: string, connectionId: string): Promise<BrandIngestionHealth>;
};

const DEFAULT_DEPS: BrandIngestionHealthDeps = {
  getContext: getBrandManagementContext,
  getConnection: (brandId) => getActiveCommerceConnectionAnyProvider(brandId),
  getHealth: (brandId, connectionId) => getBrandIngestionHealth(brandId, connectionId),
};

export async function GET() {
  return brandIngestionHealthGetImpl();
}

export async function brandIngestionHealthGetImpl(overrides: Partial<BrandIngestionHealthDeps> = {}) {
  const deps = { ...DEFAULT_DEPS, ...overrides };
  try {
    const context = await deps.getContext();
    if (!context?.membership?.brand) {
      const failure = getBrandContextFailure(context);
      return NextResponse.json(
        { error: failure.error, ...(failure.code ? { code: failure.code } : {}) },
        { status: failure.status },
      );
    }
    const brandId = context.membership.brand.id;
    const connection = await deps.getConnection(brandId);
    if (!connection) return NextResponse.json({ data: { health: null } });
    return NextResponse.json({ data: { health: await deps.getHealth(brandId, connection.id) } });
  } catch (error) {
    console.error("[brand/commerce/ingestion-health][GET] Error:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Failed to load ingestion health." }, { status: 500 });
  }
}
