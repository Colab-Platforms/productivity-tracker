-- KPI management: recurring responsibilities per employee (a "KPI" is a named recurring duty, with NO numeric target).
-- NEW TABLES ONLY: no column is added to any existing table. The code checks that the tables exist, so until this migration is applied the
-- application behaves exactly as before (nobody has KPIs, the task form shows no KPI box, the repetitive-task detector is unchanged).
--
--   kpi_definitions   a named duty per company (Content Research ...), frequency DAILY / WEEKLY / MONTHLY / AS_SCHEDULED
--   kpi_assignments   which employee carries which KPI (one row per person + KPI; deactivate, never delete, so history stays)
--   kpi_schedules     the dates a manager explicitly schedules for an AS_SCHEDULED assignment (only these can ever be pending)
--   task_kpi_links    the optional link from one daily task to a KPI + the work details (brand, deliverables, links)
--   task_kpi_files    supporting files of a task (stored in the private file store; sha256 lets the detector spot a reused file)
CREATE TABLE "kpi_definitions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "platformId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "frequency" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "kpi_definitions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kpi_definitions_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "kpi_definitions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "kpi_definitions_frequency_check" CHECK ("frequency" IN ('DAILY','WEEKLY','MONTHLY','AS_SCHEDULED'))
);
-- one name per company, whatever the capitals
CREATE UNIQUE INDEX "kpi_definitions_company_name_key" ON "kpi_definitions"("platformId", lower("name"));

CREATE TABLE "kpi_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "kpiId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "kpi_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kpi_assignments_kpiId_fkey" FOREIGN KEY ("kpiId") REFERENCES "kpi_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "kpi_assignments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "kpi_assignments_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "kpi_assignments_kpi_user_key" ON "kpi_assignments"("kpiId", "userId");
CREATE INDEX "kpi_assignments_user_idx" ON "kpi_assignments"("userId");

CREATE TABLE "kpi_schedules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "assignmentId" UUID NOT NULL,
  "scheduledFor" DATE NOT NULL,
  "note" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "kpi_schedules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kpi_schedules_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "kpi_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "kpi_schedules_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "kpi_schedules_assignment_date_key" ON "kpi_schedules"("assignmentId", "scheduledFor");

CREATE TABLE "task_kpi_links" (
  "taskId" UUID NOT NULL,
  "platformId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "kpiId" UUID NOT NULL,
  "assignmentId" UUID,
  "brand" TEXT,
  "deliverablesCount" INTEGER,
  "deliverablesNote" TEXT,
  "links" TEXT[] NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "task_kpi_links_pkey" PRIMARY KEY ("taskId"),
  CONSTRAINT "task_kpi_links_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "daily_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "task_kpi_links_kpiId_fkey" FOREIGN KEY ("kpiId") REFERENCES "kpi_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "task_kpi_links_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "kpi_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "task_kpi_links_deliverables_check" CHECK ("deliverablesCount" IS NULL OR "deliverablesCount" >= 0)
);
CREATE INDEX "task_kpi_links_user_idx" ON "task_kpi_links"("userId");
CREATE INDEX "task_kpi_links_kpi_idx" ON "task_kpi_links"("kpiId");

CREATE TABLE "task_kpi_files" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "taskId" UUID NOT NULL,
  "platformId" UUID NOT NULL,
  "storageKey" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "fileSize" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "task_kpi_files_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "task_kpi_files_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "daily_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "task_kpi_files_task_idx" ON "task_kpi_files"("taskId");
CREATE INDEX "task_kpi_files_hash_idx" ON "task_kpi_files"("sha256");
