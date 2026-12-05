CREATE TABLE "Campaign" (
    "number" SERIAL NOT NULL,
    "templateId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("number")
);

ALTER TABLE "SendRun" ADD COLUMN "campaignNumber" INTEGER,
    ADD COLUMN "campaignSkipped" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Message" ADD COLUMN "campaignNumber" INTEGER;

CREATE INDEX "Campaign_templateId_number_idx" ON "Campaign"("templateId", "number");
CREATE INDEX "SendRun_campaignNumber_createdAt_idx" ON "SendRun"("campaignNumber", "createdAt");
CREATE UNIQUE INDEX "Message_campaignNumber_phone_key" ON "Message"("campaignNumber", "phone");

ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "Template"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SendRun" ADD CONSTRAINT "SendRun_campaignNumber_fkey"
    FOREIGN KEY ("campaignNumber") REFERENCES "Campaign"("number") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Message" ADD CONSTRAINT "Message_campaignNumber_fkey"
    FOREIGN KEY ("campaignNumber") REFERENCES "Campaign"("number") ON DELETE SET NULL ON UPDATE CASCADE;
