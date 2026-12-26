import { prisma } from "../lib/prisma";
import { demo, syncSubscriptions } from "../lib/synnex-import";
import { businessDay } from "../lib/dates";

async function seed() {
  if (!demo || process.env.DATABASE_URL !== "postgresql://synnex:local_test_only@127.0.0.1:55439/synnex_test")
    throw new Error("Nur für lokale Testdatenbank");
  if (await prisma.synnexSubscription.count()) return;
  await syncSubscriptions(prisma);
  for (const [id, name] of [
    ["11", "Nordlicht GmbH"],
    ["22", "Seeblick KG"],
  ]) {
    await prisma.customer.upsert({
      where: { id },
      update: {},
      create: { id, name, street: "Testgasse 1", zip: "1010", city: "Wien" },
    });
  }
  for (const [id, name, unitPrice] of [
    ["standard", "Microsoft 365 Business Standard", 14],
    ["exchange", "Exchange Online (Plan 1)", 55],
    ["premium", "Microsoft 365 Business Premium", 23],
  ] as const) {
    await prisma.softwareItem.upsert({
      where: { id },
      update: {},
      create: { id, name, unitPrice, unit: "Lizenz" },
    });
  }
  for (const sub of await prisma.synnexSubscription.findMany()) {
    if (sub.externalId === "104") continue;
    await prisma.synnexSubscription.update({
      where: { id: sub.id },
      data: {
        customerId: sub.externalCustomer,
        softwareItemId: sub.externalId === "102" ? "exchange" : "standard",
        purchasePrice: sub.externalId === "102" ? 36 : 9.5,
      },
    });
  }
  for (const [customerId, quantity] of [
    ["11", 9],
    ["22", 6],
  ] as const) {
    await prisma.recurringInvoice.create({
      data: {
        customerId,
        name: "Microsoft 365 · Test",
        autoSend: false,
        nextRun: businessDay(),
        lines: {
          create: {
            position: 1,
            softwareItemId: "standard",
            quantity,
            unit: "Lizenz",
            supplyKind: "ELECTRONIC_SERVICE",
          },
        },
      },
    });
  }
}
seed().finally(() => prisma.$disconnect());
