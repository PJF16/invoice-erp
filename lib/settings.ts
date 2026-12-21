import { encryptSecret, decryptSecret } from "@/lib/secret-storage";
import { prisma } from "@/lib/prisma";
import type { CompanySettings } from "@/lib/generated/prisma/client";

export async function getSettings(client: Pick<typeof prisma, "companySettings"> = prisma) {
  return client.companySettings.upsert({
    where: { id: "singleton" },
    update: {},
    create: { id: "singleton" },
  });
}

export function encryptSmtpSecret(value: string) {
  return encryptSecret("smtp", value);
}

export function decryptSmtpSecret(value: string) {
  return decryptSecret("smtp", value);
}

export function publicSmtpSettings(settings: CompanySettings) {
  return {
    host: settings.smtpHost,
    port: settings.smtpPort,
    security: settings.smtpSecurity as "STARTTLS" | "TLS" | "NONE",
    user: settings.smtpUser,
    from: settings.smtpFrom,
    passwordConfigured: Boolean(settings.smtpPasswordEncrypted),
    configured: Boolean(settings.smtpHost || process.env.SMTP_HOST || process.env.SMTP_JSON === "1"),
    source: process.env.SMTP_JSON === "1" ? "JSON" as const : settings.smtpHost ? "DATABASE" as const : process.env.SMTP_HOST ? "ENV" as const : "NONE" as const,
  };
}

export async function isSmtpConfigured(settings?: Pick<CompanySettings, "smtpHost">) {
  const current = settings ?? await getSettings();
  return Boolean(current.smtpHost || process.env.SMTP_HOST || process.env.SMTP_JSON === "1");
}
