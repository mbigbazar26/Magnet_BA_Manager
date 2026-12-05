BEGIN;
ALTER TABLE "Message" ADD COLUMN "campaignAttempt" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "Message_campaignNumber_phone_campaignAttempt_key"
    ON "Message"("campaignNumber", "phone", "campaignAttempt");
DROP INDEX "Message_campaignNumber_phone_key";
COMMIT;
