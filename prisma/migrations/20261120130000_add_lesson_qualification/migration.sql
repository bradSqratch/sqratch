-- CreateEnum
CREATE TYPE "LessonParticipationPolicy" AS ENUM ('LEGACY_SELF_REPORTED', 'CHECKPOINT');

-- CreateEnum
CREATE TYPE "LegacyRewardClaimStatus" AS ENUM ('PENDING_REVIEW', 'GRANTED', 'DECLINED', 'SUPERSEDED');

-- AlterTable
ALTER TABLE "Lesson" ADD COLUMN     "participationPolicy" "LessonParticipationPolicy" NOT NULL DEFAULT 'LEGACY_SELF_REPORTED',
ADD COLUMN     "participationPolicyChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LessonCheckpoint" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "prompt" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),

    CONSTRAINT "LessonCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LessonCheckpointAnswer" (
    "checkpointId" TEXT NOT NULL,
    "correctOptionIndex" INTEGER NOT NULL,

    CONSTRAINT "LessonCheckpointAnswer_pkey" PRIMARY KEY ("checkpointId")
);

-- CreateTable
CREATE TABLE "LessonCheckpointAttempt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "isCorrect" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonCheckpointAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LessonQualification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "checkpointVersion" INTEGER NOT NULL,
    "qualifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonQualification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseQualification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "lessonIds" JSONB NOT NULL,
    "qualifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseQualification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegacyRewardClaim" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "status" "LegacyRewardClaimStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "completedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "pointTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegacyRewardClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LessonCheckpoint_lessonId_retiredAt_idx" ON "LessonCheckpoint"("lessonId", "retiredAt");

-- CreateIndex
CREATE UNIQUE INDEX "LessonCheckpoint_lessonId_version_key" ON "LessonCheckpoint"("lessonId", "version");

-- CreateIndex
CREATE INDEX "LessonCheckpointAttempt_userId_lessonId_createdAt_idx" ON "LessonCheckpointAttempt"("userId", "lessonId", "createdAt");

-- CreateIndex
CREATE INDEX "LessonCheckpointAttempt_checkpointId_idx" ON "LessonCheckpointAttempt"("checkpointId");

-- CreateIndex
CREATE INDEX "LessonQualification_lessonId_idx" ON "LessonQualification"("lessonId");

-- CreateIndex
CREATE UNIQUE INDEX "uq_lesson_qual" ON "LessonQualification"("userId", "lessonId");

-- CreateIndex
CREATE INDEX "CourseQualification_courseId_idx" ON "CourseQualification"("courseId");

-- CreateIndex
CREATE UNIQUE INDEX "uq_course_qual" ON "CourseQualification"("userId", "courseId");

-- CreateIndex
CREATE INDEX "LegacyRewardClaim_status_createdAt_idx" ON "LegacyRewardClaim"("status", "createdAt");

-- CreateIndex
CREATE INDEX "LegacyRewardClaim_lessonId_idx" ON "LegacyRewardClaim"("lessonId");

-- CreateIndex
CREATE UNIQUE INDEX "LegacyRewardClaim_userId_lessonId_key" ON "LegacyRewardClaim"("userId", "lessonId");

-- AddForeignKey
ALTER TABLE "LessonCheckpoint" ADD CONSTRAINT "LessonCheckpoint_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonCheckpointAnswer" ADD CONSTRAINT "LessonCheckpointAnswer_checkpointId_fkey" FOREIGN KEY ("checkpointId") REFERENCES "LessonCheckpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonCheckpointAttempt" ADD CONSTRAINT "LessonCheckpointAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonCheckpointAttempt" ADD CONSTRAINT "LessonCheckpointAttempt_checkpointId_fkey" FOREIGN KEY ("checkpointId") REFERENCES "LessonCheckpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonQualification" ADD CONSTRAINT "LessonQualification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonQualification" ADD CONSTRAINT "LessonQualification_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonQualification" ADD CONSTRAINT "LessonQualification_checkpointId_fkey" FOREIGN KEY ("checkpointId") REFERENCES "LessonCheckpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseQualification" ADD CONSTRAINT "CourseQualification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseQualification" ADD CONSTRAINT "CourseQualification_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegacyRewardClaim" ADD CONSTRAINT "LegacyRewardClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegacyRewardClaim" ADD CONSTRAINT "LegacyRewardClaim_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

