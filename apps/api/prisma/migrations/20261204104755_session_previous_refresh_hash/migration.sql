-- 上一枚已旋转走的刷新令牌哈希（#159）。再拿它来只结束这一条会话。
ALTER TABLE "Session" ADD COLUMN "previousRefreshHash" TEXT;
