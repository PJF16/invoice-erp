CREATE TYPE "ArchiveStatus" AS ENUM ('UNKNOWN', 'OPEN', 'PARTIAL', 'PAID', 'CANCELED', 'CREDIT');
CREATE TABLE "SumUpDocument" (
    "number" TEXT NOT NULL,
    "issueDate" DATE NOT NULL,
    "dueDate" DATE,
    "customerName" TEXT NOT NULL,
    "customerNumber" TEXT,
    "uid" TEXT,
    "netTotal" DECIMAL(12,2) NOT NULL,
    "taxTotal" DECIMAL(12,2) NOT NULL,
    "grossTotal" DECIMAL(12,2) NOT NULL,
    "sourceStatus" TEXT NOT NULL,
    "paymentInfo" TEXT NOT NULL,
    "status" "ArchiveStatus" NOT NULL,
    "paidOn" DATE,
    "changedBy" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedBy" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "pdf" BYTEA,
    "pdfName" TEXT,

    CONSTRAINT "SumUpDocument_pkey" PRIMARY KEY ("number")
);
CREATE INDEX "SumUpDocument_issueDate_idx" ON "SumUpDocument"("issueDate");
