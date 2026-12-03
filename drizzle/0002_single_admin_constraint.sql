ALTER TABLE "admin_users" ADD COLUMN "singleton" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_users" ADD CONSTRAINT "admin_users_singleton_unique" UNIQUE("singleton");