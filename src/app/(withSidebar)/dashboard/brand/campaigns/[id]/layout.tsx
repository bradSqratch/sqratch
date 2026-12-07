import React from "react";
import { CampaignWorkspaceHeader } from "@/components/brand/campaign-workspace-header";

/**
 * Campaign workspace chrome (header, tabs, advisory readiness) around the
 * existing campaign pages. Access gating stays in the parent brand layout; this
 * layout adds navigation only and never blocks or redirects.
 */
export default async function BrandCampaignWorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <>
      <CampaignWorkspaceHeader campaignId={id} />
      {children}
    </>
  );
}
