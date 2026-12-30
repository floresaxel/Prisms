-- Access tokens for the MCP endpoint (/api/mcp): what an AI assistant signs in with.
-- Only the SHA-256 of a token is stored. Server-internal: not in the PowerSync
-- publication (0009 lists its tables by name) and in no export.
CREATE TABLE "mcp_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"hint" text NOT NULL,
	"access" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "mcp_tokens_access_check" CHECK ("mcp_tokens"."access" IN ('read','write'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tokens_hash_uq" ON "mcp_tokens" USING btree ("token_hash");
--> statement-breakpoint
CREATE INDEX "mcp_tokens_user" ON "mcp_tokens" USING btree ("user_id");