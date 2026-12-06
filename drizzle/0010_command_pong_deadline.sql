ALTER TABLE "commands"
  ADD COLUMN "ack_deadline_at" timestamp with time zone DEFAULT (now() + interval '30 seconds') NOT NULL;
--> statement-breakpoint
ALTER TABLE "commands" DROP CONSTRAINT "commands_result_check";
--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_result_check" CHECK ("result" IN ('pending', 'pong', 'unknown'));
