import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

type Purpose = "smtp" | "open-banking";

function encryptionKey(purpose: Purpose) {
  const secret = (purpose === "smtp" ? process.env.SMTP_ENCRYPTION_KEY : process.env.OPEN_BANKING_ENCRYPTION_KEY) || process.env.AUTH_SECRET;
  if (!secret) throw new Error("Schlüssel für Zugangsdaten fehlt");
  return createHash("sha256").update(`invoice-erp-${purpose}:${secret}`).digest();
}

export function encryptSecret(purpose: Purpose, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(purpose), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptSecret(purpose: Purpose, value: string) {
  const [version, iv, tag, encrypted] = value.split(":");
  if (version !== "v1" || !iv || !tag || !encrypted) throw new Error("Gespeicherte Zugangsdaten sind ungültig");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(purpose), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64")), decipher.final()]).toString("utf8");
}
