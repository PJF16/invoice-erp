import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

const database = process.env.TEST_DATABASE_URL;
test("Bankzugang verschlüsselt speichern, Konten einzeln begrenzen und Zugang entfernen", { skip: !database }, async (t) => {
  assert.match(new URL(database!).pathname, /_test$/);
  process.env.DATABASE_URL = database;
  process.env.OPEN_BANKING_ENCRYPTION_KEY = crypto.randomUUID();
  delete process.env.OPEN_BANKING_CREDENTIALS;
  const { prisma } = await import("../../lib/prisma");
  const { saveBankSettings, limitImportRange, listBankAccounts, clearBankSettings, bankingSource } = await import("../../lib/open-banking");
  const privateKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey
    .export({ format: "der", type: "pkcs8" }).toString("base64");
  const apiKey = crypto.randomUUID();
  const credentials = JSON.stringify({ apiBaseUrl: "https://open-banking.io", encryptionKey: { privateKey } });
  const a = crypto.randomUUID(), b = crypto.randomUUID();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://open-banking.io/api/accounts");
    if (new Headers(init.headers).get("X-Api-Key") !== apiKey) return new Response(null, { status: 401 });
    return Response.json([a, b].map((id) => ({ id, currency: "EUR" })));
  });
  const query = { accountId: a, from: "2026-09-01", to: "2026-12-31" };
  try {
    assert.equal(await bankingSource(), "NONE");
    const result = await saveBankSettings({ credentials, apiKey });
    assert.equal(result.source, "DATABASE");
    const stored = await prisma.openBankingSettings.findFirstOrThrow();
    for (const secret of [privateKey, apiKey]) {
      assert.ok(!JSON.stringify(result).includes(secret));
      assert.ok(!stored.credentialsEncrypted.includes(secret));
    }
    await assert.rejects(saveBankSettings({ credentials, apiKey: "wrong" }), /Abruf/);
    await assert.rejects(saveBankSettings({ credentials: credentials.replace("open-banking.io", "example.org"), apiKey }), /JSON-Datei/);
    await saveBankSettings({ accounts: [{ accountId: a, importFrom: "2026-10-01" }, { accountId: b, importFrom: "2026-11-01" }] });
    assert.deepEqual((await listBankAccounts()).map((r) => r.importFrom), ["2026-10-01", "2026-11-01"]);
    assert.equal((await limitImportRange(query)).from, "2026-10-01");
    assert.equal((await limitImportRange({ ...query, accountId: b })).from, "2026-11-01");
    assert.equal((await limitImportRange({ ...query, from: "2026-12-01" })).from, "2026-12-01");
    await assert.rejects(limitImportRange({ ...query, to: "2026-09-30" }), /Importbeginn/);
    await saveBankSettings({ accounts: [{ accountId: a, importFrom: null }] });
    assert.deepEqual(await limitImportRange(query), query);
    assert.equal((await clearBankSettings()).source, "NONE");
    assert.equal((await limitImportRange({ ...query, accountId: b })).from, "2026-11-01");
  } finally {
    await prisma.openBankingAccount.deleteMany({ where: { accountId: { in: [a, b] } } });
    await prisma.$disconnect();
  }
});
