-- CreateTable users
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email_verified_at" TIMESTAMPTZ(6),
    "disabled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "users_email_lower_key" ON "users" (lower("email"));

-- CreateTable auth_tokens
CREATE TABLE "auth_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "contact_id" UUID,
    "purpose" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "auth_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "auth_tokens_one_principal" CHECK (
        ("user_id" IS NOT NULL AND "contact_id" IS NULL) OR
        ("user_id" IS NULL AND "contact_id" IS NOT NULL)
    ),
    CONSTRAINT "auth_tokens_purpose_check" CHECK (
        "purpose" IN ('verify_email', 'password_reset', 'magic_link')
    )
);

CREATE UNIQUE INDEX "auth_tokens_token_hash_key" ON "auth_tokens" ("token_hash");
CREATE INDEX "auth_tokens_user_id_idx" ON "auth_tokens" ("user_id");
CREATE INDEX "auth_tokens_expires_at_idx" ON "auth_tokens" ("expires_at");

-- Grants: global identity tables; only sf_app (auth module) may access.
REVOKE ALL PRIVILEGES ON TABLE "users" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE "auth_tokens" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE "users" TO sf_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "auth_tokens" TO sf_app;
