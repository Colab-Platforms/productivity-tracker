-- Recruit CRM: NEW TABLES ONLY. No existing table, column or row is touched. Before this migration every /api/recruit route answers "not set up"
-- and the rest of the app behaves exactly as before. Read and written with raw SQL (no Prisma models), like the other additive modules.

-- A recruiter is an ordinary employee account that HR has flagged. Their role does not change.
CREATE TABLE "recruiters" (
    "userId" UUID NOT NULL,
    "platformId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recruiters_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "recruiters" ADD CONSTRAINT "recruiters_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruiters" ADD CONSTRAINT "recruiters_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruiters" ADD CONSTRAINT "recruiters_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A job role being hired for.
CREATE TABLE "recruit_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platformId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recruit_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recruit_jobs_status_chk" CHECK ("status" IN ('OPEN', 'CLOSED'))
);
CREATE INDEX "recruit_jobs_platformId_idx" ON "recruit_jobs"("platformId");
ALTER TABLE "recruit_jobs" ADD CONSTRAINT "recruit_jobs_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_jobs" ADD CONSTRAINT "recruit_jobs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One applicant for one job. The same person may be a candidate for two different jobs, never twice for the same job (phone or e-mail).
CREATE TABLE "recruit_candidates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platformId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "assigneeId" UUID,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "phoneKey" TEXT,
    "email" TEXT,
    "emailKey" TEXT,
    "location" TEXT,
    "currentCompany" TEXT,
    "experience" TEXT,
    "cvLink" TEXT,
    "cvKey" TEXT,
    "cvName" TEXT,
    "disposition" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'NEW',
    "callbackAt" TIMESTAMP(3),
    "lastRemark" TEXT,
    "lastCalledAt" TIMESTAMP(3),
    "importId" UUID,
    "onboardedUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recruit_candidates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recruit_candidates_stage_chk" CHECK ("stage" IN ('NEW', 'CALLING', 'SHORTLISTED', 'INTERVIEW', 'SELECTED', 'CLOSED', 'ONBOARDED')),
    CONSTRAINT "recruit_candidates_disposition_chk" CHECK ("disposition" IS NULL OR "disposition" IN ('RINGING', 'BUSY', 'CALLBACK', 'FOLLOW_UP', 'REJECTED', 'NOT_INTERESTED', 'SHORTLISTED', 'CALL_REJECTED'))
);
CREATE INDEX "recruit_candidates_platformId_idx" ON "recruit_candidates"("platformId");
CREATE INDEX "recruit_candidates_assigneeId_idx" ON "recruit_candidates"("assigneeId");
CREATE INDEX "recruit_candidates_jobId_idx" ON "recruit_candidates"("jobId");
CREATE UNIQUE INDEX "recruit_candidates_job_phone_key" ON "recruit_candidates"("jobId", "phoneKey") WHERE "phoneKey" IS NOT NULL;
CREATE UNIQUE INDEX "recruit_candidates_job_email_key" ON "recruit_candidates"("jobId", "emailKey") WHERE "emailKey" IS NOT NULL;
ALTER TABLE "recruit_candidates" ADD CONSTRAINT "recruit_candidates_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_candidates" ADD CONSTRAINT "recruit_candidates_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "recruit_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_candidates" ADD CONSTRAINT "recruit_candidates_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "recruit_candidates" ADD CONSTRAINT "recruit_candidates_onboardedUserId_fkey" FOREIGN KEY ("onboardedUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The call questionnaire: one row per candidate, the answers kept as one JSON object.
CREATE TABLE "recruit_questionnaires" (
    "candidateId" UUID NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "isComplete" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recruit_questionnaires_pkey" PRIMARY KEY ("candidateId")
);
ALTER TABLE "recruit_questionnaires" ADD CONSTRAINT "recruit_questionnaires_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "recruit_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_questionnaires" ADD CONSTRAINT "recruit_questionnaires_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Interview rounds (Round 1, 2, 3 ...), online (link) or offline (address).
CREATE TABLE "recruit_rounds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "candidateId" UUID NOT NULL,
    "roundNo" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "link" TEXT,
    "address" TEXT,
    "interviewer" TEXT,
    "result" TEXT NOT NULL DEFAULT 'PENDING',
    "feedback" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    CONSTRAINT "recruit_rounds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recruit_rounds_mode_chk" CHECK ("mode" IN ('ONLINE', 'OFFLINE')),
    CONSTRAINT "recruit_rounds_result_chk" CHECK ("result" IN ('PENDING', 'PASSED', 'REJECTED'))
);
CREATE UNIQUE INDEX "recruit_rounds_candidate_round_key" ON "recruit_rounds"("candidateId", "roundNo");
ALTER TABLE "recruit_rounds" ADD CONSTRAINT "recruit_rounds_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "recruit_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_rounds" ADD CONSTRAINT "recruit_rounds_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- History of everything that happened to a candidate (calls, reassignments, rounds, e-mails). Rows are only ever added.
CREATE TABLE "recruit_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "candidateId" UUID NOT NULL,
    "platformId" UUID NOT NULL,
    "actorId" UUID,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recruit_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "recruit_events_candidateId_idx" ON "recruit_events"("candidateId", "createdAt");
ALTER TABLE "recruit_events" ADD CONSTRAINT "recruit_events_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "recruit_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_events" ADD CONSTRAINT "recruit_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A company's own wording for a candidate e-mail. No row = the built-in wording.
CREATE TABLE "recruit_email_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platformId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recruit_email_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recruit_email_templates_key_chk" CHECK ("key" IN ('ONLINE_INVITE', 'OFFLINE_INVITE', 'REJECTED', 'SELECTED'))
);
CREATE UNIQUE INDEX "recruit_email_templates_platform_key" ON "recruit_email_templates"("platformId", "key");
ALTER TABLE "recruit_email_templates" ADD CONSTRAINT "recruit_email_templates_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recruit_email_templates" ADD CONSTRAINT "recruit_email_templates_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
