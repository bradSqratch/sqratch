import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getCreatorOverviewCards } from "../src/lib/creator-overview";

type WhereArgs = Record<string, unknown>;

function fakeDb(options: { experienceIds?: string[]; counts?: number[]; views?: number }) {
  const calls: { model: string; method: string; args: WhereArgs }[] = [];
  const counts = [...(options.counts ?? [3, 1, 1, 2])];
  const record = (model: string, method: string, args: WhereArgs) => calls.push({ model, method, args });
  const db = {
    experience: {
      findMany: async (args: WhereArgs) => {
        record("experience", "findMany", args);
        return (options.experienceIds ?? ["e1", "e2"]).map((id) => ({ id }));
      },
      count: async (args: WhereArgs) => {
        record("experience", "count", args);
        return counts.shift() ?? 0;
      },
    },
    question: {
      count: async (args: WhereArgs) => {
        record("question", "count", args);
        return 5;
      },
    },
    analyticsEvent: {
      count: async (args: WhereArgs) => {
        record("analyticsEvent", "count", args);
        return options.views ?? 42;
      },
    },
  };
  return { db, calls };
}

test("overview counts scope every query to the creator profile", async () => {
  const { db, calls } = fakeDb({ counts: [3, 1, 1, 2], views: 42 });
  const cards = await getCreatorOverviewCards(db as never, "profile_1");

  assert.deepEqual(cards, {
    experiencesCount: 3,
    draftsCount: 1,
    draftsWithCampaignsCount: 1,
    unansweredQACount: 5,
    views: 42,
  });
  for (const call of calls) {
    const text = JSON.stringify(call.args);
    if (call.model === "analyticsEvent") continue;
    assert.match(text, /profile_1|"creatorId":"profile_1"/, `${call.model}.${call.method} must be creator-scoped`);
  }
});

test("draft-with-campaigns counts only unpublished experiences that have a campaign attachment", async () => {
  const { db, calls } = fakeDb({});
  await getCreatorOverviewCards(db as never, "profile_1");
  const draftsWithCampaigns = calls.filter(
    (call) => call.model === "experience" && call.method === "count",
  )[2];
  assert.deepEqual(draftsWithCampaigns.args, {
    where: { creatorId: "profile_1", isActive: false, campaigns: { some: {} } },
  });
});

test("unanswered Q&A counts only OPEN questions on the creator's experiences", async () => {
  const { db, calls } = fakeDb({});
  await getCreatorOverviewCards(db as never, "profile_1");
  const question = calls.find((call) => call.model === "question");
  assert.deepEqual(question?.args, {
    where: { experience: { creatorId: "profile_1" }, status: "OPEN" },
  });
});

test("views are only queried for the creator's experience ids and skipped when there are none", async () => {
  const withExperiences = fakeDb({ experienceIds: ["e1", "e2"] });
  await getCreatorOverviewCards(withExperiences.db as never, "profile_1");
  const views = withExperiences.calls.find((call) => call.model === "analyticsEvent");
  assert.deepEqual(views?.args, {
    where: { name: "experience_view", experienceId: { in: ["e1", "e2"] } },
  });

  const none = fakeDb({ experienceIds: [] });
  const cards = await getCreatorOverviewCards(none.db as never, "profile_1");
  assert.equal(cards.views, 0);
  assert.equal(none.calls.some((call) => call.model === "analyticsEvent"), false);
});

test("dashboard summary delegates creator counts to the shared helper", () => {
  const route = readFileSync("src/app/api/me/dashboard-summary/route.ts", "utf8");
  assert.match(route, /getCreatorOverviewCards\(prisma, creatorProfile\.id\)/);
});

test("overview links the unanswered and draft cards to their management screens", () => {
  const page = readFileSync("src/app/(withSidebar)/dashboard/page.tsx", "utf8");
  assert.match(page, /title="Unanswered Q&A"[\s\S]*?href="\/dashboard\/creator\/qa"/);
  assert.match(page, /title="Drafts with campaigns"[\s\S]*?href="\/dashboard\/creator\/experiences"/);
});
