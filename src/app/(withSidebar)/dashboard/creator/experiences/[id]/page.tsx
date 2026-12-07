import { redirect } from "next/navigation";

export default async function CreatorExperienceIndexPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/dashboard/creator/experiences/${encodeURIComponent(id)}/edit`);
}
