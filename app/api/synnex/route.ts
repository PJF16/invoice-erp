import { prisma } from "@/lib/prisma";
import { ApiError, handleApiError, requireAdmin } from "@/lib/api-helpers";
import { account, configured, syncSubscriptions } from "@/lib/synnex-import";
import { reconciliation } from "@/lib/synnex";
import { synnexActionSchema } from "@/lib/validation";
import { addDays, addInterval, businessDay } from "@/lib/dates";
import { createDraftInvoiceTx } from "@/lib/invoices";
import { getSettings } from "@/lib/settings";

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const parsed = synnexActionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Bitte Zuordnung, Menge und Einkaufspreis prüfen.");
    const input = parsed.data;
    if (input.action === "sync") {
      if (!configured) throw new ApiError(400, "StreamOne-Zugang fehlt.");
      try {
        return Response.json({ message: `${await syncSubscriptions(prisma)} Abos importiert.` });
      } catch (error) {
        const reason =
          error instanceof Error && /^StreamOne HTTP \d+$/.test(error.message)
            ? error.message
            : "Zugang oder Daten prüfen";
        throw new ApiError(502, `Import fehlgeschlagen (${reason}). Bisherige Daten bleiben erhalten.`);
      }
    }
    const conflict = new ApiError(
      409,
      "Daten haben sich geändert. Bitte Seite aktualisieren und Zuordnung prüfen.",
    );
    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(62149012)`;
        if (input.action === "map") {
          const { id, version, customerId, softwareItemId, purchasePrice } = input;
          if (
            softwareItemId &&
            !(await tx.softwareItem.findFirst({
              where: { id: softwareItemId, active: true, catalogType: "SOFTWARE" },
            }))
          )
            throw conflict;
          const saved = await tx.synnexSubscription.updateMany({
            where: { id, account, updatedAt: new Date(version), present: true },
            data: { customerId, softwareItemId, purchasePrice },
          });
          if (!saved.count) throw conflict;
          return { message: "Zuordnung gespeichert." };
        }
        const today = businessDay();
        const group = (await reconciliation(tx, today)).groups.find((g) => g.action.id === input.id);
        if (
          !group ||
          group.action.customerId !== input.customerId ||
          group.action.softwareItemId !== input.softwareItemId ||
          group.action.interval !== input.interval ||
          input.quantity !== (input.action === "draft" ? group.draftQuantity : group.templateQuantity)
        )
          throw conflict;
        const customer = await tx.customer.findUniqueOrThrow({ where: { id: input.customerId } });
        const { product } = group;
        const line = {
          softwareItemId: product.id,
          quantity: input.quantity,
          unit: product.unit,
          supplyKind: product.supplyKind,
          taxRate: customer.defaultTaxTreatment === "STANDARD" ? 20 : 0,
        };
        const base = { customerId: customer.id, taxTreatment: customer.defaultTaxTreatment };
        if (input.action === "template") {
          const template = await tx.recurringInvoice.create({
            data: {
              ...base,
              name: `TD SYNNEX · ${product.name}`,
              interval: input.interval,
              nextRun: today,
              active: false,
              autoSend: false,
              lines: { create: { ...line, position: 1 } },
            },
          });
          return { href: `/recurring/${template.id}/edit` };
        }
        const invoice = await createDraftInvoiceTx(tx, {
          ...base,
          issueDate: today,
          dueDate: addDays(today, customer.paymentDays ?? (await getSettings(tx)).paymentDays),
          servicePeriodStart: today,
          servicePeriodEnd: addDays(addInterval(today, input.interval), -1),
          lines: [
            {
              ...line,
              description: [product.name, product.description].filter(Boolean).join("\n"),
              unitPrice: Number(product.unitPrice),
            },
          ],
        });
        return { href: `/invoices/${invoice.id}` };
      },
      { timeout: 15000 },
    );
    return Response.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
