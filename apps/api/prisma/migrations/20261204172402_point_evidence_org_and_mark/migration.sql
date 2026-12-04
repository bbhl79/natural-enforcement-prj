-- 点位和证据同一次迁移（#163）。
-- 先加可空列，把已有行的所属组织写成根、安全标记写成常规、范畴写成空，再把所属组织和等级改成不可空。
-- 创建人留空，以后也不回填。空间索引和会话索引是手写的，不在这里删。

ALTER TABLE "EnforcementPoint"
    ADD COLUMN "organizationId" TEXT,
    ADD COLUMN "createdById" TEXT,
    ADD COLUMN "clearance" TEXT,
    ADD COLUMN "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "EvidenceRecord"
    ADD COLUMN "organizationId" TEXT,
    ADD COLUMN "createdById" TEXT,
    ADD COLUMN "clearance" TEXT,
    ADD COLUMN "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "EnforcementPoint"
SET "organizationId" = root."id",
    "clearance" = 'routine',
    "categories" = ARRAY[]::TEXT[]
FROM (SELECT "id" FROM "Organization" WHERE "isRoot") AS root
WHERE "EnforcementPoint"."organizationId" IS NULL;

UPDATE "EvidenceRecord"
SET "organizationId" = root."id",
    "clearance" = 'routine',
    "categories" = ARRAY[]::TEXT[]
FROM (SELECT "id" FROM "Organization" WHERE "isRoot") AS root
WHERE "EvidenceRecord"."organizationId" IS NULL;

ALTER TABLE "EnforcementPoint"
    ALTER COLUMN "organizationId" SET NOT NULL,
    ALTER COLUMN "clearance" SET NOT NULL;

ALTER TABLE "EvidenceRecord"
    ALTER COLUMN "organizationId" SET NOT NULL,
    ALTER COLUMN "clearance" SET NOT NULL;

ALTER TABLE "EnforcementPoint"
    ADD CONSTRAINT "EnforcementPoint_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EnforcementPoint"
    ADD CONSTRAINT "EnforcementPoint_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EvidenceRecord"
    ADD CONSTRAINT "EvidenceRecord_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EvidenceRecord"
    ADD CONSTRAINT "EvidenceRecord_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
