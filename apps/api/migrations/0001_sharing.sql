CREATE TABLE "app"."invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"qr_code_id" uuid NOT NULL,
	"token" text NOT NULL,
	"role" text NOT NULL,
	"max_uses" integer,
	"uses" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invites_token_unique" UNIQUE("token"),
	CONSTRAINT "invites_role" CHECK ("app"."invites"."role" in ('viewer', 'editor'))
);
--> statement-breakpoint
CREATE TABLE "app"."profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."qr_code_people" (
	"qr_code_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qr_code_people_qr_code_id_user_id_pk" PRIMARY KEY("qr_code_id","user_id"),
	CONSTRAINT "qr_code_people_role" CHECK ("app"."qr_code_people"."role" in ('viewer', 'editor', 'admin'))
);
--> statement-breakpoint
ALTER TABLE "app"."invites" ADD CONSTRAINT "invites_qr_code_id_qr_codes_id_fk" FOREIGN KEY ("qr_code_id") REFERENCES "app"."qr_codes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."qr_code_people" ADD CONSTRAINT "qr_code_people_qr_code_id_qr_codes_id_fk" FOREIGN KEY ("qr_code_id") REFERENCES "app"."qr_codes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invites_code_idx" ON "app"."invites" USING btree ("qr_code_id");--> statement-breakpoint
CREATE INDEX "qr_code_people_user_idx" ON "app"."qr_code_people" USING btree ("user_id");