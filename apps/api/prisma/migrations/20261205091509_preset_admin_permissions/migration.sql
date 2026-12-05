-- 三员预置角色补上规格 §17 的权限点。admin:enter 已在身份模型里。
-- 预置角色的权限点平时不可改，触发器只在这次插入期间放开。

ALTER TABLE "RolePermission" DISABLE TRIGGER role_permission_immutable;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT "id", permission_id
FROM "Role"
CROSS JOIN (
    VALUES
        ('sysadmin', 'org:manage'),
        ('sysadmin', 'user:manage'),
        ('secadmin', 'user:read'),
        ('secadmin', 'org:read'),
        ('secadmin', 'role:manage'),
        ('secadmin', 'grant:manage'),
        ('secadmin', 'taskforce:manage'),
        ('secadmin', 'session:revoke'),
        ('secadmin', 'lock:clear'),
        ('secadmin', 'mfa:unbind'),
        ('auditadmin', 'audit:read'),
        ('auditadmin', 'audit:export')
) AS preset(code, permission_id)
WHERE "Role"."code" = preset.code
ON CONFLICT DO NOTHING;

ALTER TABLE "RolePermission" ENABLE TRIGGER role_permission_immutable;
