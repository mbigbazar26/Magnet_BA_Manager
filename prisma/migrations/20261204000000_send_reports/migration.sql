CREATE TABLE "SendRun" (
    "id" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "eligible" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "SendRun_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Message" ADD COLUMN "sendRunId" TEXT, ADD COLUMN "errorCode" TEXT;
CREATE INDEX "SendRun_createdAt_idx" ON "SendRun"("createdAt");
CREATE INDEX "Message_sendRunId_idx" ON "Message"("sendRunId");
ALTER TABLE "Message" ADD CONSTRAINT "Message_sendRunId_fkey"
    FOREIGN KEY ("sendRunId") REFERENCES "SendRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
