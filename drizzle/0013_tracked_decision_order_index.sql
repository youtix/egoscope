DROP INDEX "tracked_case_decisions_case_idx";--> statement-breakpoint
CREATE INDEX "tracked_case_decisions_case_idx" ON "tracked_case_decisions" USING btree ("tracked_case_id","id");