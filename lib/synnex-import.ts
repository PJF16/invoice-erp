import { z } from "zod";
import type { PrismaClient } from "@/lib/generated/prisma/client";

const identifier = z.union([z.string().trim().min(1), z.number().int().nonnegative()]).transform(String);
const count = z
  .union([z.string().regex(/^\d+$/), z.number()])
  .transform(Number)
  .pipe(z.number().int().min(0).max(2147483647));
const pageSchema = z.object({
  totalCount: count.optional(),
  paginationResponse: z.object({ totalSize: count }).optional(),
  items: z.array(
    z.object({
      id: identifier,
      customerId: identifier,
      customerName: z.string().nullish(),
      subscriptionTotalLicenses: count.nullish(),
      subscriptionStatus: z.string().min(1),
      subscriptionName: z.string().nullish(),
      ccpSkuId: z.string().nullish(),
      ccpProductInfo: z
        .object({ skuDisplayName: z.string().nullish(), productDisplayName: z.string().nullish() })
        .nullish(),
      subscriptionBillingCycle: z.string().nullish(),
      subscriptionBillingTerm: z.string().nullish(),
      subscriptionEndDate: z.string().nullish(),
      autoRenew: z.boolean().nullish(),
      cost: z.number().nullish(),
      currency: z.string().nullish(),
      billingCurrency: z.string().nullish(),
      isTrial: z.boolean().nullish(),
    }),
  ),
});

export const demo = process.env.SYNNEX_DEMO === "1";
export const account = demo ? "demo" : process.env.SYNNEX_ACCOUNT_ID?.trim() || "";
export const configured = demo || Boolean(account && process.env.SYNNEX_ACCESS_TOKEN);

const samples = [
  ["101", "Nordlicht GmbH", "Microsoft 365 Business Standard", 12, "monthly", 9.5],
  ["102", "Nordlicht GmbH", "Exchange Online (Plan 1)", 4, "annual", 36],
  ["103", "Seeblick KG", "Microsoft 365 Business Standard", 6, "monthly", 9.5],
  ["104", "Seeblick KG", "Microsoft 365 Business Premium", 3, "monthly", 18],
] as const;
export const demoPage = {
  totalCount: "4",
  items: samples.map(([id, customerName, subscriptionName, quantity, subscriptionBillingCycle, cost]) => ({
    id,
    customerName,
    customerId: customerName === samples[0][1] ? "11" : "22",
    subscriptionName,
    ccpSkuId: subscriptionName,
    subscriptionTotalLicenses: String(quantity),
    subscriptionBillingCycle,
    subscriptionBillingTerm: "P1Y",
    subscriptionStatus: "ACTIVE",
    autoRenew: id !== "102",
    subscriptionEndDate: "2030-12-31T00:00:00Z",
    cost,
    currency: "EUR",
  })),
};

async function readPage(offset: number) {
  if (demo) return demoPage;
  if (!configured || !/^[a-zA-Z0-9_-]+$/.test(account)) throw new Error("Konfiguration fehlt");
  const url = new URL(`https://ion.tdsynnex.com/api/v3/accounts/${account}/subscriptions`);
  url.searchParams.set("pagination.limit", "50");
  url.searchParams.set("pagination.offset", String(offset));
  const result = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.SYNNEX_ACCESS_TOKEN}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!result.ok) throw new Error(`StreamOne HTTP ${result.status}`);
  return result.json();
}

export async function collectSubscriptions(getPage: (offset: number) => Promise<unknown> = readPage) {
  const ids = new Set<string>();
  const records = [];
  let total: number | undefined;
  do {
    const page = pageSchema.parse(await getPage(ids.size));
    const size = page.totalCount ?? page.paginationResponse?.totalSize;
    if (
      size === undefined ||
      size > 100000 ||
      (total !== undefined && size !== total) ||
      (!page.items.length && ids.size < size)
    )
      throw new Error("Unvollständige Aboliste");
    total = size;
    for (const entry of page.items) {
      if (ids.has(entry.id) || ids.size >= total) throw new Error("Inkonsistente Aboliste");
      ids.add(entry.id);
      const ends = entry.subscriptionEndDate ? new Date(entry.subscriptionEndDate) : null;
      if (ends && !Number.isFinite(ends.getTime())) throw new Error("Ungültiges Enddatum");
      records.push({
        externalId: entry.id,
        externalCustomer: entry.customerId,
        customerName: entry.customerName || entry.customerId,
        product:
          entry.ccpProductInfo?.skuDisplayName ||
          entry.subscriptionName ||
          entry.ccpProductInfo?.productDisplayName ||
          entry.id,
        sku: entry.ccpSkuId || "",
        quantity: entry.subscriptionTotalLicenses ?? 0,
        status: entry.isTrial ? "TRIAL" : entry.subscriptionStatus.toUpperCase(),
        cycle: entry.subscriptionBillingCycle?.toLowerCase() || "",
        term: entry.subscriptionBillingTerm || "",
        ends,
        renew: entry.autoRenew ?? null,
        reportedCost:
          entry.cost == null ? null : `${entry.cost} ${entry.currency || entry.billingCurrency || "?"}`,
      });
    }
  } while (ids.size < total);
  return records;
}

export async function syncSubscriptions(db: PrismaClient) {
  const importedAt = new Date();
  const records = await collectSubscriptions();
  await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(62149012)`;
      if (await tx.synnexSubscription.findFirst({ where: { account, importedAt: { gt: importedAt } } }))
        throw new Error("Neuerer Import vorhanden");
      const previous = await tx.synnexSubscription.findMany({ where: { account } });
      const byId = new Map(previous.map((s) => [s.externalId, s]));
      await tx.synnexSubscription.updateMany({ where: { account, present: true }, data: { present: false } });
      for (const record of records) {
        const old = byId.get(record.externalId);
        const reset =
          old &&
          (old.externalCustomer !== record.externalCustomer ||
            old.sku !== record.sku ||
            old.product !== record.product ||
            old.cycle !== record.cycle);
        const data = { ...record, importedAt, present: true };
        await tx.synnexSubscription.upsert({
          where: { account_externalId: { account, externalId: record.externalId } },
          create: { account, ...data },
          update: {
            ...data,
            ...(reset
              ? { customerId: null, softwareItemId: null, purchasePrice: null }
              : old?.reportedCost !== record.reportedCost
                ? { purchasePrice: null }
                : {}),
          },
        });
      }
    },
    { timeout: 60000 },
  );
  return records.length;
}
