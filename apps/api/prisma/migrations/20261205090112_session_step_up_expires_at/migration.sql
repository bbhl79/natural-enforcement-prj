-- 免问窗口的到期时刻记在这条管理会话上。空表示窗口关着。
-- 到期拿这个时刻和当前时钟比，不靠键的剩余时间。

ALTER TABLE "Session" ADD COLUMN "stepUpExpiresAt" TIMESTAMP(3);
