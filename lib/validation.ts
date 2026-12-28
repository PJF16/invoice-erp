import { businessDay } from "@/lib/dates";
import { z } from "zod";
import { normalizeDateInput } from "@/lib/localized-input";

const optionalTrimmed = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

const optionalOfferNumber = z
  .string()
  .trim()
  .max(100, "Angebotsnummer darf maximal 100 Zeichen lang sein")
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

export const itemSchema = z.object({
  name: z.string().trim().min(1, "Name ist erforderlich"),
  sku: optionalTrimmed,
  barcode: optionalTrimmed,
  description: optionalTrimmed,
  supplyKind: z.enum(["GOODS", "SERVICE", "ELECTRONIC_SERVICE"]).default("GOODS"),
});

export const warehouseSchema = z.object({
  name: z.string().trim().min(1, "Name ist erforderlich"),
  location: optionalTrimmed,
});

export const movementSchema = z
  .object({
    itemId: z.string().min(1),
    warehouseId: z.string().min(1),
    type: z.enum(["IN", "OUT", "ADJUST"]),
    quantity: z.number().int("Menge muss ganzzahlig sein").min(0),
    customerId: optionalTrimmed,
    supplier: optionalTrimmed,
    note: optionalTrimmed,
  })
  .superRefine((movement, ctx) => {
    if (movement.customerId && movement.type !== "OUT") {
      ctx.addIssue({
        code: "custom",
        path: ["customerId"],
        message: "Ein Kunde kann nur bei einem Lagerausgang angegeben werden",
      });
    }
  });

export const movementBillingStatusSchema = z.object({
  billingStatus: z.enum(["PENDING", "INVOICED", "GIFTED"]),
});

const taxTreatment = z.enum(["STANDARD", "REVERSE_CHARGE", "INTRA_EU_SUPPLY", "EXPORT", "THIRD_COUNTRY_SERVICE"]);
const supplyKind = z.enum(["GOODS", "SERVICE", "ELECTRONIC_SERVICE"]);
const softwareSupplyKind = z.enum(["SERVICE", "ELECTRONIC_SERVICE"]);
const taxRate = z.union([z.literal(0), z.literal(10), z.literal(13), z.literal(20)]);
const maxAmount = 99_999_999;
const money = z.number().min(0).max(maxAmount);
const documentPrice = z.number().min(-maxAmount).max(maxAmount);
const dateString = z.string().transform((value, ctx) => {
  const normalized = normalizeDateInput(value);
  if (normalized) return new Date(normalized);
  if (z.iso.datetime().safeParse(value).success) return new Date(value);
  ctx.addIssue({ code: "custom", message: "Ungültiges Datum. Bitte TT.MM.JJJJ verwenden." });
  return z.NEVER;
});

const customerFields = z.object({
  customerNumber: optionalTrimmed,
  name: z.string().trim().min(1, "Name ist erforderlich"),
  firstName: optionalTrimmed,
  lastName: optionalTrimmed,
  contactPerson: optionalTrimmed,
  email: z.email("Ungültige E-Mail-Adresse").nullable().optional().or(z.literal("").transform(() => null)),
  street: z.string().trim().default(""),
  zip: z.string().trim().default(""),
  city: z.string().trim().default(""),
  country: z.string().trim().default("Österreich"),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "ISO-Ländercode mit zwei Buchstaben erforderlich").default("AT"),
  customerType: z.enum(["BUSINESS", "CONSUMER"]).default("BUSINESS"),
  uid: optionalTrimmed,
  defaultTaxTreatment: taxTreatment.default("STANDARD"),
  paymentDays: z.number().int().min(0).max(365).nullable().optional(),
  notes: optionalTrimmed,
});

export const customerSchema = customerFields.superRefine((customer, ctx) => {
  if (customer.customerType !== "CONSUMER") return;
  if (!customer.firstName) {
    ctx.addIssue({ code: "custom", path: ["firstName"], message: "Vorname ist erforderlich" });
  }
  if (!customer.lastName) {
    ctx.addIssue({ code: "custom", path: ["lastName"], message: "Nachname ist erforderlich" });
  }
});

export const customerPatchSchema = customerFields.partial();

export const portalImpersonationSchema = z.object({
  customerId: z.string().trim().min(1, "Kunde ist erforderlich"),
});

export function customerDisplayName(customer: { customerType: "BUSINESS" | "CONSUMER"; name: string; firstName?: string | null; lastName?: string | null }) {
  return customer.customerType === "CONSUMER"
    ? [customer.firstName, customer.lastName].map((part) => part?.trim()).filter(Boolean).join(" ")
    : customer.name.trim();
}

export const softwareItemSchema = z.object({
  name: z.string().trim().min(1, "Name ist erforderlich"),
  description: optionalTrimmed,
  unitPrice: money,
  unit: z.string().trim().min(1).default("Monat"),
  active: z.boolean().default(true),
  supplyKind: softwareSupplyKind.default("ELECTRONIC_SERVICE"),
  catalogType: z.enum(["SOFTWARE", "SERVICE"]).default("SOFTWARE"),
});

const documentLineSchema = z.object({
  description: z.string().trim().min(1, "Bezeichnung ist erforderlich"),
  quantity: z.number().min(0.01, "Menge muss mindestens 0,01 betragen"),
  unit: z.string().trim().min(1).default("Stk"),
  unitPrice: documentPrice,
  taxRate: taxRate.default(20),
  supplyKind: supplyKind.default("SERVICE"),
  softwareItemId: optionalTrimmed,
  itemId: optionalTrimmed,
  warehouseId: optionalTrimmed,
  sourceMovementId: optionalTrimmed,
  sourceDeliveryNoteLineId: optionalTrimmed,
});

function validateDocumentLine(
  line: z.infer<typeof documentLineSchema>,
  ctx: z.RefinementCtx,
) {
  if (line.sourceMovementId && line.sourceDeliveryNoteLineId) {
    ctx.addIssue({ code: "custom", path: ["sourceDeliveryNoteLineId"], message: "Eine Position darf nur eine Kundenübergabe referenzieren" });
  }
  if (Boolean(line.itemId) !== Boolean(line.warehouseId) && !line.sourceDeliveryNoteLineId) {
    ctx.addIssue({
      code: "custom",
      path: [line.itemId ? "warehouseId" : "itemId"],
      message: "Hardware-Artikel und Lager müssen gemeinsam angegeben werden",
    });
  }
  if (line.itemId && !Number.isInteger(line.quantity)) {
    ctx.addIssue({
      code: "custom",
      path: ["quantity"],
      message: "Hardware-Mengen müssen ganzzahlig sein",
    });
  }
  if (line.itemId && line.softwareItemId) {
    ctx.addIssue({
      code: "custom",
      path: ["softwareItemId"],
      message: "Eine Position kann nicht gleichzeitig Software- und Hardwareartikel sein",
    });
  }
}

export const invoiceLineSchema = documentLineSchema.superRefine(validateDocumentLine);

export const invoiceSchema = z.object({
  customerId: z.string().min(1, "Kunde ist erforderlich"),
  issueDate: dateString,
  dueDate: dateString,
  deliveryDate: dateString.nullable().optional(),
  servicePeriodStart: dateString.nullable().optional(),
  servicePeriodEnd: dateString.nullable().optional(),
  taxTreatment: taxTreatment.default("STANDARD"),
  notes: optionalTrimmed,
  lines: z.array(invoiceLineSchema).min(1, "Mindestens eine Position ist erforderlich"),
}).superRefine((invoice, ctx) => {
  if (invoice.dueDate < invoice.issueDate) ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Fälligkeit darf nicht vor dem Rechnungsdatum liegen" });
  if (Boolean(invoice.servicePeriodStart) !== Boolean(invoice.servicePeriodEnd)) ctx.addIssue({ code: "custom", path: ["servicePeriodEnd"], message: "Der Leistungszeitraum benötigt ein Von- und ein Bis-Datum" });
  if (invoice.servicePeriodStart && invoice.servicePeriodEnd && invoice.servicePeriodEnd < invoice.servicePeriodStart) ctx.addIssue({ code: "custom", path: ["servicePeriodEnd"], message: "Das Ende des Leistungszeitraums darf nicht vor dem Beginn liegen" });
});

export const offerLineSchema = documentLineSchema
  .omit({ sourceMovementId: true, sourceDeliveryNoteLineId: true })
  .superRefine(validateDocumentLine);

export const offerSchema = z
  .object({
    number: optionalOfferNumber,
    customerId: z.string().min(1, "Kunde ist erforderlich"),
    issueDate: dateString,
    validUntil: dateString,
    deliveryDate: dateString.nullable().optional(),
    servicePeriodStart: dateString.nullable().optional(),
    servicePeriodEnd: dateString.nullable().optional(),
    taxTreatment: taxTreatment.default("STANDARD"),
    notes: optionalTrimmed,
    lines: z.array(offerLineSchema).min(1, "Mindestens eine Position ist erforderlich"),
  })
  .refine((offer) => offer.validUntil >= offer.issueDate, {
    path: ["validUntil"],
    message: "Gültig-bis-Datum darf nicht vor dem Angebotsdatum liegen",
  })
  .refine(
    (offer) => Boolean(offer.servicePeriodStart) === Boolean(offer.servicePeriodEnd),
    {
      path: ["servicePeriodEnd"],
      message: "Der Leistungszeitraum benötigt ein Von- und ein Bis-Datum",
    },
  )
  .refine(
    (offer) => !offer.servicePeriodStart || !offer.servicePeriodEnd || offer.servicePeriodEnd >= offer.servicePeriodStart,
    {
      path: ["servicePeriodEnd"],
      message: "Das Ende des Leistungszeitraums darf nicht vor dem Beginn liegen",
    },
  );

export const offerStatusSchema = z.object({
  status: z.enum(["OPEN", "ACCEPTED", "REJECTED"]),
});

export const finalizeOfferSchema = z.object({
  number: z.string().trim().min(1, "Angebotsnummer ist erforderlich").max(100).optional(),
  issueDate: dateString.optional(),
});

export const deliveryNoteSchema = z.object({
  customerId: z.string().min(1, "Kunde ist erforderlich"),
  issueDate: dateString.optional(),
  deliveryMethod: z.enum(["STOCK", "DISTRIBUTOR_DIRECT"]).default("STOCK"),
  distributor: optionalTrimmed,
  distributorReference: optionalTrimmed,
  trackingNumber: optionalTrimmed,
  notes: optionalTrimmed,
  lines: z.array(z.object({
    itemId: z.string().min(1, "Artikel ist erforderlich"),
    warehouseId: optionalTrimmed,
    quantity: z.number().int("Menge muss ganzzahlig sein").positive("Menge muss größer als 0 sein"),
  })).min(1, "Mindestens eine Position ist erforderlich").max(200, "Maximal 200 Positionen pro Lieferschein"),
}).superRefine((note, ctx) => {
  if (note.deliveryMethod === "STOCK") {
    note.lines.forEach((line, index) => {
      if (!line.warehouseId) ctx.addIssue({ code: "custom", path: ["lines", index, "warehouseId"], message: "Lager ist erforderlich" });
    });
  } else if (!note.distributor) {
    ctx.addIssue({ code: "custom", path: ["distributor"], message: "Distributor ist erforderlich" });
  }
});

export const cancellationSchema = z.object({
  reason: z.string().trim().min(3, "Bitte einen Stornogrund angeben").max(500),
});

export const deliveryNoteCancellationSchema = cancellationSchema.extend({
  lines: z.array(z.object({
    lineId: z.string().min(1, "Position ist erforderlich"),
    quantity: z.number().int("Menge muss ganzzahlig sein").positive("Menge muss größer als 0 sein"),
  })).min(1, "Mindestens eine Position auswählen").max(200, "Maximal 200 Positionen pro Storno").optional(),
});

export const paymentSchema = z.object({
  amount: z.number().gt(0, "Betrag muss größer als 0 sein").max(99_999_999).multipleOf(0.01, "Bitte höchstens zwei Nachkommastellen angeben"),
  date: dateString,
  method: z.enum(["BANK_TRANSFER", "CASH", "CARD", "DIRECT_DEBIT", "PAYPAL", "OTHER"]).default("BANK_TRANSFER"),
  reference: optionalTrimmed,
  note: optionalTrimmed,
  grantSkonto: z.boolean().default(false),
});

export const recurringLineSchema = z
  .object({
    softwareItemId: optionalTrimmed,
    description: optionalTrimmed,
    unitPrice: money.nullable().optional(),
    priceAdjustmentType: z.enum(["ABSOLUTE", "PERCENTAGE"]).default("ABSOLUTE"),
    priceAdjustmentValue: z.number().min(0, "Aufschlag oder Rabatt darf nicht negativ sein").max(99_999_999).default(0),
    priceAdjustmentIsDiscount: z.boolean().default(false),
    quantity: z.number().min(0.01, "Menge muss mindestens 0,01 betragen"),
    unit: z.string().trim().default("Stk"),
    taxRate: taxRate.default(20),
    supplyKind: supplyKind.default("SERVICE"),
  })
  .refine((l) => l.softwareItemId || (l.description && l.unitPrice != null), {
    message: "Position braucht entweder einen Softwareartikel oder Bezeichnung + Preis",
  })
  .refine((l) => l.softwareItemId || l.priceAdjustmentValue === 0, {
    message: "Aufschläge und Rabatte sind nur bei Softwareartikeln möglich",
    path: ["priceAdjustmentValue"],
  });

export const recurringInvoiceSchema = z.object({
  name: z.string().trim().min(1, "Name ist erforderlich"),
  customerId: z.string().min(1, "Kunde ist erforderlich"),
  interval: z.enum(["MONTHLY", "QUARTERLY", "YEARLY"]).default("MONTHLY"),
  nextRun: dateString.refine((date) => date >= businessDay(), {
    message: "Die nächste Ausführung darf nicht in der Vergangenheit liegen. Bitte das Jahr prüfen.",
  }),
  active: z.boolean().default(true),
  autoSend: z.boolean().default(true),
  taxTreatment: taxTreatment.default("STANDARD"),
  notes: optionalTrimmed,
  lines: z.array(recurringLineSchema).min(1, "Mindestens eine Position ist erforderlich"),
});

export const finalizeInvoiceSchema = z.object({
  acknowledgeUidWarning: z.boolean().default(false),
  uidCheckOverrideReason: z.string().trim().min(3).max(500).nullable().optional(),
});

export const settingsSchema = z.object({
  name: z.string().trim().default(""),
  street: z.string().trim().default(""),
  zip: z.string().trim().default(""),
  city: z.string().trim().default(""),
  country: z.string().trim().default("Österreich"),
  uid: z.string().trim().default(""),
  iban: z.string().trim().default(""),
  bic: z.string().trim().default(""),
  bankName: z.string().trim().default(""),
  email: z.string().trim().default(""),
  phone: z.string().trim().default(""),
  invoicePrefix: z.string().trim().max(20).default(""),
  invoiceNumberCycle: z.enum(["YEARLY", "DAILY", "CUSTOM"]).default("YEARLY"),
  nextInvoiceNumber: z
    .number()
    .int("Die nächste Rechnungsnummer muss ganzzahlig sein")
    .min(1, "Die nächste Rechnungsnummer muss mindestens 1 sein")
    .max(2_147_483_646, "Die nächste Rechnungsnummer ist zu groß")
    .optional(),
  offerPrefix: z.string().trim().max(20).default("ANG-"),
  deliveryNotePrefix: z.string().trim().max(20).default("LS-"),
  paymentDays: z.number().int().min(0).max(365).default(14),
  emailSubject: z.string().trim().min(1).default("Rechnung {nummer}"),
  emailBody: z.string().min(1),
  autoReminders: z.boolean().default(false),
  reminderDays: z.number().int().min(1).max(90).default(7),
  maxReminders: z.number().int().min(1).max(10).default(3),
  reminderSubject: z.string().trim().min(1).default("Zahlungserinnerung zu Rechnung {nummer}"),
  reminderBody: z.string().min(1),
  skontoPercent: z.number().int().min(0).max(100).default(0),
  skontoDays: z.number().int().min(0).max(365).default(0),
});

const smtpSingleLine = z.string().trim().max(500).refine((value) => !/[\r\n]/.test(value), {
  message: "Der Wert darf keinen Zeilenumbruch enthalten",
});

export const smtpSettingsSchema = z.object({
  host: smtpSingleLine,
  port: z.number().int("Der SMTP-Port muss ganzzahlig sein").min(1).max(65535),
  security: z.enum(["STARTTLS", "TLS", "NONE"]),
  user: smtpSingleLine,
  password: z.string().max(1024).refine((value) => !/[\r\n]/.test(value), {
    message: "Das SMTP-Passwort darf keinen Zeilenumbruch enthalten",
  }),
  from: smtpSingleLine,
}).superRefine((settings, ctx) => {
  if (settings.host && !settings.from) {
    ctx.addIssue({ code: "custom", path: ["from"], message: "Absender ist erforderlich" });
  }
});

const invoiceTypeArray = z
  .array(z.enum(["INVOICE", "CREDIT_NOTE"]))
  .min(1, "Mindestens ein Dokumenttyp ist erforderlich");

export const exportFilterSchema = z.object({
  dateFrom: dateString.nullable().optional(),
  dateTo: dateString.nullable().optional(),
  types: invoiceTypeArray,
  status: z.enum(["OPEN", "SENT", "PAID", "CANCELED"]).nullable().optional(),
  customerId: optionalTrimmed,
});

const emailListSchema = z
  .string()
  .trim()
  .min(1, "E-Mail-Adresse ist erforderlich")
  .refine(
    (v) =>
      v
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .every((s) => z.email().safeParse(s).success),
    "Eine oder mehrere E-Mail-Adressen sind ungültig",
  );

export const exportScheduleSchema = z.object({
  name: z.string().trim().min(1, "Name ist erforderlich"),
  active: z.boolean().default(true),
  interval: z.enum(["MONTHLY", "QUARTERLY", "YEARLY"]).default("MONTHLY"),
  nextRun: dateString,
  period: z.enum(["PREVIOUS_MONTH", "PREVIOUS_QUARTER", "PREVIOUS_YEAR", "ALL_TIME"]).default("PREVIOUS_MONTH"),
  types: invoiceTypeArray,
  recipientEmail: emailListSchema,
  emailSubject: z.string().trim().min(1).default("Belegexport {zeitraum}"),
  emailBody: z.string().min(1),
});

const singleLine = z.string().trim().max(255).refine((value) => !/[\r\n]/.test(value), {
  message: "Der Wert darf keinen Zeilenumbruch enthalten",
});

export const backupSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    target: z.enum(["LOCAL", "SMB"]).default("SMB"),
    interval: z.enum(["DAILY", "WEEKLY", "MONTHLY"]).default("DAILY"),
    nextRun: dateString.nullable(),
    localPath: singleLine.default("/backups"),
    smbHost: singleLine.default(""),
    smbPort: z.number().int().min(1).max(65535).default(445),
    smbShare: singleLine.default(""),
    smbPath: singleLine.default("invoice-erp"),
    smbDomain: singleLine.default(""),
    smbUsername: singleLine.default(""),
    smbPassword: z.string().max(1024).refine((value) => !/[\r\n]/.test(value), {
      message: "Das SMB-Passwort darf keinen Zeilenumbruch enthalten",
    }).default(""),
  })
  .superRefine((settings, ctx) => {
    if (settings.enabled && !settings.nextRun) {
      ctx.addIssue({ code: "custom", path: ["nextRun"], message: "Nächste Ausführung ist erforderlich" });
    }
    if (settings.target === "LOCAL" && !settings.localPath.startsWith("/")) {
      ctx.addIssue({ code: "custom", path: ["localPath"], message: "Der lokale Pfad muss absolut sein" });
    }
    if (settings.target === "SMB" && settings.enabled) {
      for (const [field, label] of [
        ["smbHost", "SMB-Server"],
        ["smbShare", "SMB-Freigabe"],
        ["smbUsername", "SMB-Benutzername"],
      ] as const) {
        if (!settings[field]) {
          ctx.addIssue({ code: "custom", path: [field], message: `${label} ist erforderlich` });
        }
      }
      if (/[/\\]/.test(settings.smbShare)) {
        ctx.addIssue({
          code: "custom",
          path: ["smbShare"],
          message: "Die SMB-Freigabe darf keinen Pfad enthalten",
        });
      }
      if (/[/\\]/.test(settings.smbHost)) {
        ctx.addIssue({
          code: "custom",
          path: ["smbHost"],
          message: "Beim SMB-Server nur Hostname oder IP-Adresse eingeben",
        });
      }
      if (/[";]/.test(settings.smbPath)) {
        ctx.addIssue({
          code: "custom",
          path: ["smbPath"],
          message: "Der SMB-Unterordner enthält ungültige Zeichen",
        });
      }
      if (settings.smbPath.split(/[/\\]+/).some((segment) => segment === "." || segment === "..")) {
        ctx.addIssue({
          code: "custom",
          path: ["smbPath"],
          message: "Der SMB-Unterordner darf keine relativen Pfadsegmente enthalten",
        });
      }
    }
  });

const moduleArray = z.array(z.enum(["STOCK", "INVOICES"])).default(["STOCK", "INVOICES"]);

export const userSchema = z.object({
  email: z.email("Ungültige E-Mail-Adresse"),
  name: z.string().trim().min(1, "Name ist erforderlich"),
  password: z.string().min(8, "Passwort muss mindestens 8 Zeichen haben"),
  role: z.enum(["ADMIN", "MEMBER"]).default("MEMBER"),
  modules: moduleArray,
});

export const updateUserSchema = z.object({
  email: z.email("Ungültige E-Mail-Adresse").optional(),
  name: z.string().trim().min(1, "Name ist erforderlich"),
  role: z.enum(["ADMIN", "MEMBER"]).default("MEMBER"),
  modules: moduleArray,
  password: z.union([z.string().min(8, "Passwort muss mindestens 8 Zeichen haben"), z.literal("")]).optional(),
});

export const apiKeySchema = z.object({
  name: z.string().trim().min(1, "Name ist erforderlich").max(100),
  expiresAt: z.union([
    z.iso.date().transform((value) => new Date(`${value}T23:59:59.999Z`)),
    z.iso.datetime().transform((value) => new Date(value)),
  ]).nullable().optional(),
});

export const paymentByNumberSchema = paymentSchema.extend({
  invoiceNumber: z.string().trim().min(1, "Rechnungsnummer fehlt"),
}).strict();

export const openBankingImportSchema = z.object({
  accountId: z.string().trim().min(1).max(256),
  from: z.iso.date(),
  to: z.iso.date(),
}).strict().refine(({ from, to }) => from <= to, "Ungültiger Zeitraum");

export const openBankingSettingsSchema = z.union([
  z.object({
    credentials: z.string().trim().min(1).max(65536),
    apiKey: z.string().trim().max(4096).optional(),
  }).strict(),
  z.object({
    accounts: z.array(z.object({
      accountId: z.string().trim().min(1).max(256),
      importFrom: z.iso.date().nullable(),
    }).strict()).min(1).max(500),
  }).strict(),
]);

export const invoiceRecipientSchema = z.strictObject({
  revision: z.number("Ungültige Version").int("Ungültige Version").nonnegative("Ungültige Version"),
  customerName: z.string("Name fehlt").trim().min(1, "Name fehlt").max(250, "Name zu lang")
    .regex(/^[^\r\n]+$/, "Der Name muss einzeilig sein"),
  customerAddress: z.string("Anschrift fehlt").trim().max(500, "Anschrift zu lang")
    .refine(value => value.split("\n").length <= 8, "Maximal acht Adresszeilen"),
  customerUid: z.string("Ungültige UID").trim().max(50, "UID zu lang")
    .regex(/^[^\r\n]*$/, "Die UID muss einzeilig sein").transform(value => value || null),
});

export const bankExclusionSchema = z.strictObject({
  accountKey: z.string().trim().max(300).default(""),
  field: z.enum(["IBAN", "NAME", "TEXT"]),
  value: z.string().trim().min(3).max(200),
}).transform((input) => ({
  ...input, value: input.field === "IBAN" ? input.value.replace(/\s/g, "").toUpperCase() : input.value,
})).refine((input) => input.field !== "IBAN" || /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(input.value));

export const bankFilterSchema = z.object({
  account: z.string().trim().max(300).default(""),
  status: z.enum(["", "BOOKED", "UNBOOKED", "OPEN", "EXCLUDED", "IGNORED"]).default(""),
  direction: z.enum(["", "IN", "OUT"]).default(""),
  q: z.string().trim().max(200).default(""),
  from: z.union([z.literal(""), z.iso.date()]).default(""),
  to: z.union([z.literal(""), z.iso.date()]).default(""),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
}).refine(({ from, to }) => !from || !to || from <= to, "Ungültiger Zeitraum");

export const reminderReviewSchema = z.object({
  eventId: z.string().min(1),
  accepted: z.boolean(),
});

export const synnexActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync") }),
  z.object({
    action: z.literal("map"),
    id: z.string().min(1),
    version: z.iso.datetime(),
    customerId: z.string().min(1).nullable(),
    softwareItemId: z.string().min(1).nullable(),
    purchasePrice: z.number().min(0).max(99999999.99).multipleOf(0.01).nullable(),
  }),
  z.object({
    action: z.enum(["template", "draft"]),
    id: z.string().min(1),
    quantity: z.number().int().positive(),
    customerId: z.string().min(1),
    softwareItemId: z.string().min(1),
    interval: z.enum(["MONTHLY", "YEARLY", "QUARTERLY"]),
  }),
]);

export const archivePaymentSchema = z.object({
  number: z.string().min(1).max(120),
  revision: z.number().int().nonnegative(),
  status: z.enum(["UNKNOWN", "OPEN", "PARTIAL", "PAID"]),
  paidOn: z.iso.date().nullable(),
}).refine(value => !value.paidOn || value.status === "PAID");
