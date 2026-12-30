-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_test_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_test_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE INDEX "tenant_test_items_organization_id_idx" ON "tenant_test_items"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_test_items_organization_id_id_key" ON "tenant_test_items"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "tenant_test_items" ADD CONSTRAINT "tenant_test_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tenant isolation
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;

CREATE POLICY "organizations_tenant_isolation" ON "organizations"
    USING ("id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK ("id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "tenant_test_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_test_items" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_test_items_tenant_isolation" ON "tenant_test_items"
    USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- App role privileges
REVOKE CREATE ON SCHEMA "public" FROM PUBLIC;
REVOKE CREATE ON SCHEMA "public" FROM sf_app;
GRANT USAGE ON SCHEMA "public" TO sf_app;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "public" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "public" FROM sf_app;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "public" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "public" FROM sf_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "organizations" TO sf_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "tenant_test_items" TO sf_app;
