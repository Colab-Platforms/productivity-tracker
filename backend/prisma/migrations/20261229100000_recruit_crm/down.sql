-- Rollback: removes ONLY the Recruit CRM tables (and every candidate, call note and round typed into them). Nothing else is affected.
DROP TABLE IF EXISTS "recruit_events";
DROP TABLE IF EXISTS "recruit_rounds";
DROP TABLE IF EXISTS "recruit_questionnaires";
DROP TABLE IF EXISTS "recruit_candidates";
DROP TABLE IF EXISTS "recruit_email_templates";
DROP TABLE IF EXISTS "recruit_jobs";
DROP TABLE IF EXISTS "recruiters";
