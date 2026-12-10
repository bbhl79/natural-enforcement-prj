-- 根组织显示名改为实际机构名（#152 界面反馈）。organization_immutable 触发器拒绝运行期改写，
-- 迁移自己临时停用这一只触发器，只改 isRoot 那一行的显示名，其余列不动。
ALTER TABLE "Organization" DISABLE TRIGGER organization_immutable;

UPDATE "Organization"
SET "displayName" = '广州市规划和自然资源局'
WHERE "isRoot";

ALTER TABLE "Organization" ENABLE TRIGGER organization_immutable;
