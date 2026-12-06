CREATE TABLE "push_device_registrations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "device_id" text NOT NULL,
  "token_ciphertext" text NOT NULL,
  "admin_session_id" uuid,
  "user_session_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "push_device_registrations_admin_session_id_admin_sessions_id_fk" FOREIGN KEY ("admin_session_id") REFERENCES "public"."admin_sessions"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "push_device_registrations_user_session_id_user_sessions_id_fk" FOREIGN KEY ("user_session_id") REFERENCES "public"."user_sessions"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "push_device_registrations_one_session_check" CHECK (("admin_session_id" IS NOT NULL AND "user_session_id" IS NULL) OR ("admin_session_id" IS NULL AND "user_session_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "push_device_registrations_admin_device_idx" ON "push_device_registrations" USING btree ("admin_session_id","device_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "push_device_registrations_user_device_idx" ON "push_device_registrations" USING btree ("user_session_id","device_id");
--> statement-breakpoint
CREATE TABLE "push_tasks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "alert_id" uuid NOT NULL,
  "transition" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_error_code" text,
  "accepted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "push_tasks_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE restrict ON UPDATE no action,
  CONSTRAINT "push_tasks_transition_check" CHECK ("transition" IN ('opened', 'acknowledged', 'resolved')),
  CONSTRAINT "push_tasks_status_check" CHECK ("status" IN ('pending', 'accepted', 'failed')),
  CONSTRAINT "push_tasks_attempts_check" CHECK ("attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "push_tasks_alert_transition_idx" ON "push_tasks" USING btree ("alert_id","transition");
--> statement-breakpoint
CREATE INDEX "push_tasks_pending_idx" ON "push_tasks" USING btree ("next_attempt_at") WHERE "status" = 'pending';
