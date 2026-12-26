-- CreateTable
CREATE TABLE "SynnexSubscription" (
    "id" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "externalCustomer" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "cycle" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "ends" TIMESTAMP(3),
    "renew" BOOLEAN,
    "reportedCost" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL,
    "present" BOOLEAN NOT NULL DEFAULT true,
    "customerId" TEXT,
    "softwareItemId" TEXT,
    "purchasePrice" DECIMAL(10,2),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SynnexSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SynnexSubscription_account_externalId_key" ON "SynnexSubscription"("account", "externalId");

-- AddForeignKey
ALTER TABLE "SynnexSubscription" ADD CONSTRAINT "SynnexSubscription_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SynnexSubscription" ADD CONSTRAINT "SynnexSubscription_softwareItemId_fkey" FOREIGN KEY ("softwareItemId") REFERENCES "SoftwareItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

