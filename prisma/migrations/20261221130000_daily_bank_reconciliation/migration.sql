ALTER TABLE "BankTransaction" ADD COLUMN "manualOnly" BOOLEAN NOT NULL DEFAULT false;
-- Bestehende, möglicherweise bereits manuell korrigierte Umsätze nicht nachträglich buchen.
UPDATE "BankTransaction" SET "manualOnly" = true;

CREATE TABLE "BankReconciliationRun" (
    "id" TEXT NOT NULL DEFAULT 'singleton' PRIMARY KEY,
    "claimedAt" TIMESTAMP(3),
    "completedDay" DATE,
    "finishedAt" TIMESTAMP(3),
    "error" TEXT,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "matched" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "BankSyncCursor" (
    "accountId" TEXT PRIMARY KEY,
    "startDate" DATE,
    "through" DATE NOT NULL
);
