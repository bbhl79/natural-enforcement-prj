-- 尚未绑定的临时种子跟步骤凭证放在一起（#175）。校验通过才写入用户。
ALTER TABLE "StepCredential" ADD COLUMN "pendingTotpSecret" TEXT;
