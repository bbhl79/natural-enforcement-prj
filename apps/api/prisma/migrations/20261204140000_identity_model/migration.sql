-- 身份模型（#155）：根组织、用户、归属、角色、授予、只追加审计。
-- 根组织与三员预置角色在本迁移插入；触发器在插入之后装上，运行期拒绝改写。
-- 审计触发器是语句级，UPDATE / DELETE / TRUNCATE 即使零行、即使表所有者也会被拒绝。
-- 不拒绝 DROP TABLE。

-- CreateTable
CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "parentId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "isRoot" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "loginName" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "passwordHash" TEXT NOT NULL,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "totpSecret" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrganizationAffiliation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "dataScope" TEXT NOT NULL,

    CONSTRAINT "OrganizationAffiliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "preset" BOOLEAN NOT NULL DEFAULT false,
    "clearance" TEXT NOT NULL,
    "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "roleId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "RoleGrant" (
    "id" TEXT NOT NULL,
    "affiliationId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,

    CONSTRAINT "RoleGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditRecord" (
    "id" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "eventType" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "actorLogin" TEXT,
    "actorDisplay" TEXT,
    "targetLogin" TEXT,
    "targetDisplay" TEXT,
    "sourceNote" TEXT,
    "beforeSnapshot" JSONB,
    "afterSnapshot" JSONB,

    CONSTRAINT "AuditRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_loginName_key" ON "User"("loginName");

-- CreateIndex
CREATE UNIQUE INDEX "OrganizationAffiliation_userId_organizationId_key" ON "OrganizationAffiliation"("userId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key" ON "Role"("code");

-- CreateIndex
CREATE UNIQUE INDEX "RoleGrant_affiliationId_roleId_key" ON "RoleGrant"("affiliationId", "roleId");

-- 单根：只约束 isRoot = true 的那一行（手写，与 PostGIS 索引一样不进 Prisma schema）
CREATE UNIQUE INDEX "Organization_one_root_idx" ON "Organization"("isRoot") WHERE "isRoot";

-- AddForeignKey
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationAffiliation" ADD CONSTRAINT "OrganizationAffiliation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationAffiliation" ADD CONSTRAINT "OrganizationAffiliation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleGrant" ADD CONSTRAINT "RoleGrant_affiliationId_fkey" FOREIGN KEY ("affiliationId") REFERENCES "OrganizationAffiliation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleGrant" ADD CONSTRAINT "RoleGrant_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 根组织与三员。触发器尚未装上，这一次插入是迁移自己的事。
INSERT INTO "Organization" ("id", "displayName", "enabled", "isRoot")
VALUES (gen_random_uuid()::text, '根组织', true, true);

INSERT INTO "Role" ("id", "code", "displayName", "preset", "clearance", "categories", "enabled")
VALUES
    (gen_random_uuid()::text, 'sysadmin', '系统管理员', true, 'routine', ARRAY[]::TEXT[], true),
    (gen_random_uuid()::text, 'secadmin', '安全管理员', true, 'routine', ARRAY[]::TEXT[], true),
    (gen_random_uuid()::text, 'auditadmin', '审计管理员', true, 'routine', ARRAY[]::TEXT[], true);

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT "id", 'admin:enter' FROM "Role" WHERE "code" IN ('sysadmin', 'secadmin', 'auditadmin');

CREATE FUNCTION organization_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD."isRoot" THEN
            RAISE EXCEPTION 'root organization is immutable';
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'INSERT' THEN
        IF NEW."isRoot" THEN
            RAISE EXCEPTION 'root organization is immutable';
        END IF;
        RETURN NEW;
    ELSIF OLD."isRoot" OR NEW."isRoot" THEN
        RAISE EXCEPTION 'root organization is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER organization_immutable
    BEFORE INSERT OR UPDATE OR DELETE ON "Organization"
    FOR EACH ROW
    EXECUTE FUNCTION organization_guard();

CREATE FUNCTION role_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD."preset" THEN
            RAISE EXCEPTION 'preset role is immutable';
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'INSERT' THEN
        IF NEW."preset" THEN
            RAISE EXCEPTION 'preset role is immutable';
        END IF;
        RETURN NEW;
    ELSIF OLD."preset" OR NEW."preset" THEN
        RAISE EXCEPTION 'preset role is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER role_immutable
    BEFORE INSERT OR UPDATE OR DELETE ON "Role"
    FOR EACH ROW
    EXECUTE FUNCTION role_guard();

CREATE FUNCTION role_permission_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    rid text;
    is_preset boolean;
BEGIN
    IF TG_OP = 'DELETE' THEN
        rid := OLD."roleId";
    ELSE
        rid := NEW."roleId";
    END IF;
    SELECT "preset" INTO is_preset FROM "Role" WHERE "id" = rid;
    IF is_preset THEN
        RAISE EXCEPTION 'preset role is immutable';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD."roleId" IS DISTINCT FROM NEW."roleId" THEN
        SELECT "preset" INTO is_preset FROM "Role" WHERE "id" = OLD."roleId";
        IF is_preset THEN
            RAISE EXCEPTION 'preset role is immutable';
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER role_permission_immutable
    BEFORE INSERT OR UPDATE OR DELETE ON "RolePermission"
    FOR EACH ROW
    EXECUTE FUNCTION role_permission_guard();

CREATE FUNCTION audit_record_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    RAISE EXCEPTION 'audit records are append-only';
END;
$$;

CREATE TRIGGER audit_record_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditRecord"
    FOR EACH STATEMENT
    EXECUTE FUNCTION audit_record_append_only();
