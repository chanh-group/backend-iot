CREATE TABLE "nodes" (
	"node_id" text PRIMARY KEY NOT NULL,
	"name" text,
	"location" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "readings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "readings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"node_id" text NOT NULL,
	"temperature" double precision NOT NULL,
	"humidity" double precision NOT NULL,
	"gas" double precision NOT NULL,
	"fan" integer NOT NULL,
	"buzzer" integer NOT NULL,
	"mode" text NOT NULL,
	"state" text NOT NULL,
	"sensor_ok" boolean NOT NULL,
	"rssi" double precision NOT NULL,
	"uptime" double precision NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_node_id_nodes_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "readings_node_received_id_idx" ON "readings" USING btree ("node_id","received_at" DESC NULLS LAST,"id" DESC NULLS LAST);