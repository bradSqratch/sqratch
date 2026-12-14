import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildPublishBody,
  checkpointFeedback,
  claimDecisionSummary,
  claimStatusMessage,
  emptyCheckpointDraft,
  formatClaimDate,
  lessonRewardLine,
  policyStatusLine,
  switchConfirmLines,
  validateCheckpointDraft,
} from "../src/lib/checkpoint-copy";

const read = (path: string) => readFileSync(path, "utf8");
const LEARNER_FILES = [
  "src/components/experience/lesson-client.tsx",
  "src/components/experience/lesson-checkpoint.tsx",
];
const ADMIN_PAGE = "src/app/(withSidebar)/dashboard/admin/legacy-claims/page.tsx";

test("reward copy follows the lesson policy and never says verified", () => {
  assert.equal(lessonRewardLine({ policy: "LEGACY_SELF_REPORTED", points: 10, isOwner: false }), "Finish this lesson to earn 10 points");
  assert.equal(lessonRewardLine({ policy: "CHECKPOINT", points: 1, isOwner: false }), "Answer the checkpoint to earn 1 point");
  assert.equal(lessonRewardLine({ policy: "CHECKPOINT", points: 0, isOwner: false }), null);
  assert.equal(lessonRewardLine({ policy: "CHECKPOINT", points: 5, isOwner: true }), null, "no reward promise to the owner");
  assert.doesNotMatch(read("src/lib/checkpoint-copy.ts"), /verified/i);
  for (const file of LEARNER_FILES) assert.doesNotMatch(read(file), /verified/i, file);
});

test("claim status messages", () => {
  assert.equal(claimStatusMessage("PENDING_REVIEW", 5), "Reward under review");
  assert.equal(claimStatusMessage("PENDING_REVIEW", 0), null);
  assert.match(claimStatusMessage("DECLINED", 5) ?? "", /Answer the checkpoint to earn the reward/);
  assert.equal(claimStatusMessage("GRANTED", 5), null);
  assert.equal(claimStatusMessage(null, 5), null);
});

test("checkpoint feedback is distinct per result and states only the limit", () => {
  const outcomes = (["CORRECT", "INCORRECT", "ALREADY_QUALIFIED", "RATE_LIMITED", "CHECKPOINT_CHANGED"] as const).map(
    (result) => checkpointFeedback({ result }).text,
  );
  assert.equal(new Set(outcomes).size, outcomes.length);
  assert.match(checkpointFeedback({ result: "CORRECT", pointsAwarded: 5 }).text, /earned 5 points/);
  assert.doesNotMatch(checkpointFeedback({ result: "CORRECT" }).text, /earned/);
  const wrong = checkpointFeedback({ result: "INCORRECT" }).text;
  assert.match(wrong, /Not quite/);
  assert.match(wrong, /3 attempts every 10 minutes/);
  assert.doesNotMatch(wrong, /\d+ (attempts? )?(left|remaining)/);
  assert.match(checkpointFeedback({ result: "RATE_LIMITED", retryAt: "2026-11-19T10:30:00Z" }).text, /Try again after/);
  assert.equal(checkpointFeedback({ result: "CHECKPOINT_CHANGED" }).reload, true);
});

test("creator draft validation and publish body", () => {
  assert.ok(validateCheckpointDraft(emptyCheckpointDraft));
  const ok = { prompt: " Q? ", options: [" a ", "b"], correctOptionIndex: 1 };
  assert.equal(validateCheckpointDraft(ok), null);
  assert.deepEqual(buildPublishBody(ok), { prompt: "Q?", options: ["a", "b"], correctOptionIndex: 1 });
  assert.ok(validateCheckpointDraft({ ...ok, correctOptionIndex: null }));
  assert.ok(validateCheckpointDraft({ ...ok, options: ["a", "a"] }));
  assert.ok(validateCheckpointDraft({ ...ok, options: ["a", " "] }));
  assert.ok(validateCheckpointDraft({ ...ok, options: ["1", "2", "3", "4", "5", "6", "7"] }));
});

test("switch confirmation states every consequence plainly", () => {
  const text = switchConfirmLines(10).join(" ");
  assert.match(text, /one-way/i);
  assert.match(text, /only by answering the checkpoint correctly/);
  assert.match(text, /never paid go to a review queue/);
  assert.match(text, /already paid keep their points/);
  assert.match(text, /reward is 10 points/);
  const zero = switchConfirmLines(0).join(" ");
  assert.match(zero, /reward is 0 points/);
  assert.match(zero, /New learners must answer the checkpoint/);
  assert.match(text, /Earlier completions stay completed and still count toward the course/);
  assert.match(policyStatusLine({ policy: "CHECKPOINT", publishedVersion: 2 }), /only by answering the checkpoint correctly/);
});

test("creator editor wires the confirmation, the dirty guard and the contract", () => {
  const editor = read("src/components/creator/lesson-checkpoint-editor.tsx");
  assert.match(editor, /ConfirmDestructive/);
  assert.match(editor, /switchConfirmLines\(/);
  assert.match(editor, /useUnsavedChanges\(/);
  assert.match(editor, /\/checkpoint`/);
  assert.match(editor, /`\$\{path\}\/switch`/);
  assert.match(editor, /Preview as learner/);
  assert.match(editor, /Publish checkpoint/);
  const page = read("src/app/(withSidebar)/dashboard/creator/courses/[id]/lessons/page.tsx");
  assert.match(page, /<LessonCheckpointEditor/);
  assert.match(page, /uploadFileToSignedStorage\(\{/, "existing upload flow untouched");
  // The preview must not mark the correct option.
  const preview = editor.slice(editor.indexOf("Learner preview"));
  assert.doesNotMatch(preview, /correctOptionIndex/);
});

test("learner components never reference the answer index", () => {
  for (const file of LEARNER_FILES) assert.doesNotMatch(read(file), /correctOptionIndex/, file);
  assert.doesNotMatch(read("src/lib/checkpoint-copy.ts").split("// ----------------------------------------------------------------")[0], /correctOptionIndex/);
});

test("learner flow uses the contract and leaves playback logic alone", () => {
  const checkpoint = read("src/components/experience/lesson-checkpoint.tsx");
  assert.match(checkpoint, /\/lessons\/\$\{encodeURIComponent\(lessonId\)\}\/checkpoint/);
  assert.match(checkpoint, /checkpointId: checkpoint\.id, selectedIndex: selected/);
  assert.match(checkpoint, /requiresSignIn/);
  const client = read("src/components/experience/lesson-client.tsx");
  assert.match(read("src/lib/lesson-playback-tracker.ts"), /COMPLETION_THRESHOLD = 0\.95/);
  assert.match(client, /policy === "CHECKPOINT"/);
  assert.match(client, /lessonRewardLine\(/);
});

test("admin claims page uses the contract and requires a decline reason", () => {
  const page = read(ADMIN_PAGE);
  assert.match(page, /\/api\/admin\/legacy-reward-claims\?/);
  assert.match(page, /\/api\/admin\/legacy-reward-claims\/\$\{encodeURIComponent/);
  assert.match(page, /decision: decision\.decision/);
  assert.match(page, /nextCursor/);
  assert.match(page, /useState<ClaimStatus>\("PENDING_REVIEW"\)/);
  assert.match(page, /claim\.status === "PENDING_REVIEW"/);
  assert.match(page, /declining && !reason\.trim\(\)/);
  assert.equal(formatClaimDate(null), "Date not recorded");
  assert.match(claimDecisionSummary({ decision: "GRANT", learnerName: "Ana", lessonTitle: "L1", points: 5 }), /5 points will be paid to Ana/);
});
