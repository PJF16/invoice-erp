CREATE TABLE "OpenBankingSettings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "credentialsEncrypted" TEXT NOT NULL,
    CONSTRAINT "OpenBankingSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OpenBankingAccount" (
    "accountId" TEXT NOT NULL,
    "importFrom" DATE NOT NULL,
    CONSTRAINT "OpenBankingAccount_pkey" PRIMARY KEY ("accountId")
);
