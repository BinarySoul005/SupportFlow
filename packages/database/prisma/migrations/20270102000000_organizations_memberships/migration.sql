-- Extend organizations with settings and AI flag.
ALTER TABLE "organizations"
    ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN "ai_enabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "organizations"
    ADD CONSTRAINT "organizations_settings_object_check" CHECK (jsonb_typeof("settings") = 'object');

-- CreateTable memberships.
CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "memberships_role_check" CHECK ("role" IN ('owner', 'admin', 'agent')),
    CONSTRAINT "memberships_status_check" CHECK ("status" IN ('active', 'suspended'))
);

CREATE UNIQUE INDEX "memberships_organization_id_user_id_key" ON "memberships"("organization_id", "user_id");
CREATE UNIQUE INDEX "memberships_organization_id_id_key" ON "memberships"("organization_id", "id");
CREATE INDEX "memberships_user_id_idx" ON "memberships"("user_id");

-- Row-level security for the application role and the lookup role.
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;

CREATE POLICY "memberships_tenant_isolation" ON "memberships"
    USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY "memberships_lookup_active" ON "memberships"
    FOR SELECT TO sf_lookup
    USING ("status" = 'active');

-- Table privileges: sf_app gets the table, sf_lookup gets only lookup columns.
REVOKE ALL PRIVILEGES ON TABLE "memberships" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE "memberships" FROM sf_app;
REVOKE ALL PRIVILEGES ON TABLE "memberships" FROM sf_lookup;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "memberships" TO sf_app;
GRANT SELECT ("id", "organization_id", "user_id", "role", "status") ON TABLE "memberships" TO sf_lookup;

-- Remove the T-004 test table. Its policies and grants drop with it.
DROP TABLE "tenant_test_items";

-- Lookup function owned by sf_lookup. It returns active memberships only.
CREATE FUNCTION public.lookup_user_memberships(p_user_id uuid)
RETURNS TABLE (membership_id uuid, organization_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT m.id, m.organization_id, m.role
    FROM public.memberships m
    WHERE m.user_id = p_user_id
      AND m.status = 'active'
    ORDER BY m.organization_id, m.id;
$$;

-- Restrict EXECUTE before ownership transfer. CREATE FUNCTION adds a PUBLIC
-- EXECUTE grant. After ALTER ... OWNER TO sf_lookup, sf_migrator is not the
-- owner and REVOKE from PUBLIC on the function would only warn.
REVOKE ALL PRIVILEGES ON FUNCTION public.lookup_user_memberships(uuid) FROM PUBLIC;
REVOKE ALL PRIVILEGES ON FUNCTION public.lookup_user_memberships(uuid) FROM sf_app;
REVOKE ALL PRIVILEGES ON FUNCTION public.lookup_user_memberships(uuid) FROM sf_migrator;
GRANT EXECUTE ON FUNCTION public.lookup_user_memberships(uuid) TO sf_app;

-- Transfer ownership. sf_lookup gets CREATE on the schema for this step only.
-- The sf_lookup membership on sf_migrator is granted and revoked by the admin
-- migration wrapper, not by this migration.
GRANT USAGE ON SCHEMA public TO sf_lookup;
GRANT CREATE ON SCHEMA public TO sf_lookup;
ALTER FUNCTION public.lookup_user_memberships(uuid) OWNER TO sf_lookup;
REVOKE CREATE ON SCHEMA public FROM sf_lookup;
