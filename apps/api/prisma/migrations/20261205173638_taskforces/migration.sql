-- 专班不复用组织。点位和证据上的专班关联是可空新列，不改写所属组织和创建人。

-- AlterTable
ALTER TABLE "EnforcementPoint" ADD COLUMN "taskforceMembershipId" TEXT;

-- AlterTable
ALTER TABLE "EvidenceRecord" ADD COLUMN "taskforceMembershipId" TEXT;

-- CreateTable
CREATE TABLE "Taskforce" (
    "id" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Taskforce_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskforceOrganization" (
    "id" TEXT NOT NULL,
    "taskforceId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "lead" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "TaskforceOrganization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskforceMembership" (
    "id" TEXT NOT NULL,
    "taskforceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "TaskforceMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskforceGrant" (
    "id" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,

    CONSTRAINT "TaskforceGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TaskforceOrganization_taskforceId_organizationId_key" ON "TaskforceOrganization"("taskforceId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskforceMembership_taskforceId_userId_key" ON "TaskforceMembership"("taskforceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskforceGrant_membershipId_roleId_key" ON "TaskforceGrant"("membershipId", "roleId");

-- AddForeignKey
ALTER TABLE "EnforcementPoint" ADD CONSTRAINT "EnforcementPoint_taskforceMembershipId_fkey" FOREIGN KEY ("taskforceMembershipId") REFERENCES "TaskforceMembership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceRecord" ADD CONSTRAINT "EvidenceRecord_taskforceMembershipId_fkey" FOREIGN KEY ("taskforceMembershipId") REFERENCES "TaskforceMembership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskforceOrganization" ADD CONSTRAINT "TaskforceOrganization_taskforceId_fkey" FOREIGN KEY ("taskforceId") REFERENCES "Taskforce"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskforceOrganization" ADD CONSTRAINT "TaskforceOrganization_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskforceMembership" ADD CONSTRAINT "TaskforceMembership_taskforceId_fkey" FOREIGN KEY ("taskforceId") REFERENCES "Taskforce"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskforceMembership" ADD CONSTRAINT "TaskforceMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskforceGrant" ADD CONSTRAINT "TaskforceGrant_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "TaskforceMembership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskforceGrant" ADD CONSTRAINT "TaskforceGrant_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
