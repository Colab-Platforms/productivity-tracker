-- Recruit CRM: keep EVERY column of the imported sheet row on the candidate, exactly as written (heading -> value).
-- One additive column on a table that holds recruit data only. Existing rows stay as they are (NULL = imported before this change).
ALTER TABLE "recruit_candidates" ADD COLUMN "sheetData" JSONB;
