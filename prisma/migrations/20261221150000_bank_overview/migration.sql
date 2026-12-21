ALTER TABLE "BankTransaction"
    ADD COLUMN "accountKey" TEXT NOT NULL DEFAULT 'unknown',
    ADD COLUMN "accountName" TEXT,
    ADD COLUMN "exclusionReason" TEXT,
    ADD COLUMN "exclusionOverride" BOOLEAN NOT NULL DEFAULT false;

UPDATE "BankTransaction" SET "accountKey" = upper(regexp_replace("accountIban", '\s', '', 'g'))
WHERE length(trim("accountIban")) > 0;
CREATE INDEX "BankTransaction_accountKey_bookingDate_idx" ON "BankTransaction"("accountKey", "bookingDate");

CREATE TABLE "BankExclusionRule" (
    "id" TEXT PRIMARY KEY,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "accountKey" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "BankExclusionRule_accountKey_field_value_key" ON "BankExclusionRule"("accountKey", "field", "value");
