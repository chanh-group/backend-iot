CREATE TABLE "commands" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "node_id" text NOT NULL,
  "issued_by" text NOT NULL,
  "type" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "publish_status" text DEFAULT 'pending' NOT NULL,
  "published_at" timestamp with time zone,
  "error" text,
  "result" text DEFAULT 'pending' NOT NULL,
  "responded_at" timestamp with time zone,
  CONSTRAINT "commands_node_id_nodes_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("node_id") ON DELETE restrict ON UPDATE no action,
  CONSTRAINT "commands_type_check" CHECK ("type" = 'ping'),
  CONSTRAINT "commands_publish_status_check" CHECK ("publish_status" IN ('pending', 'published', 'publish_failed', 'publish_unknown')),
  CONSTRAINT "commands_result_check" CHECK ("result" IN ('pending', 'pong'))
);
--> statement-breakpoint
CREATE INDEX "commands_node_created_id_idx" ON "commands" USING btree ("node_id", "created_at" DESC, "id" DESC);
