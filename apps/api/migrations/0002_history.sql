CREATE TABLE "app"."history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"qr_code_id" uuid NOT NULL,
	"user_id" uuid,
	"person_id" uuid,
	"via_key" boolean DEFAULT false NOT NULL,
	"what" text NOT NULL,
	"before" text,
	"after" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."history" ADD CONSTRAINT "history_qr_code_id_qr_codes_id_fk" FOREIGN KEY ("qr_code_id") REFERENCES "app"."qr_codes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "history_code_idx" ON "app"."history" USING btree ("qr_code_id","id");--> statement-breakpoint
CREATE INDEX "history_user_idx" ON "app"."history" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "history_person_idx" ON "app"."history" USING btree ("person_id");--> statement-breakpoint
-- QR codes from before there was history start with the one thing that's known.
INSERT INTO "app"."history" ("qr_code_id", "user_id", "what", "created_at") SELECT "id", "owner_id", 'created', "created_at" FROM "app"."qr_codes" ORDER BY "created_at", "id";
