ALTER TABLE "stats_source_mappings" DROP CONSTRAINT "stats_source_mappings_established_check";--> statement-breakpoint
DROP INDEX "case_manual_decisions_case_idx";--> statement-breakpoint
CREATE INDEX "events_unmarked_type_idx" ON "events" USING btree ("event_type_id") WHERE "events"."type_link_mark" IS NULL;--> statement-breakpoint
CREATE INDEX "case_manual_decisions_case_idx" ON "case_manual_decisions" USING btree ("case_id","id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_user_classification_check" CHECK ("events"."classification_origin" IS DISTINCT FROM 'user' OR "events"."detection_confidence" IS NULL);--> statement-breakpoint
ALTER TABLE "stats_source_mappings" ADD CONSTRAINT "stats_source_mappings_established_check" CHECK (("stats_source_mappings"."status" = 'established') = ("stats_source_mappings"."source_player_ref" IS NOT NULL) AND ("stats_source_mappings"."status" = 'established') = ("stats_source_mappings"."established_at" IS NOT NULL));