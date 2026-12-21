import Link from "next/link";
import { auth } from "@/lib/auth";
import { hasModule } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { BankReconciliation } from "@/components/bank-reconciliation";
import { getReconciliationData } from "@/lib/bank-reconciliation";

export const dynamic = "force-dynamic";

export default async function BankReconciliationPage({ searchParams }: { searchParams: Promise<{ transactionId?: string }> }) {
  const session = await auth();
  if (!session?.user || !hasModule(session.user, "INVOICES")) redirect("/");
  const { transactionId } = await searchParams;
  const data = await getReconciliationData(typeof transactionId === "string" ? transactionId : undefined);
  return (
    <div className="mx-auto max-w-[100rem]">
      <h1 className="mb-1 text-2xl font-semibold">Bankabgleich</h1>
      <p className="mb-6 text-sm text-gray-500">
        <Link className="text-blue-700" href="/konten">Zur Kontoübersicht</Link>
        {transactionId && <Link className="ml-4 text-blue-700" href="/bankabgleich">Alle offenen Eingänge zeigen</Link>}
      </p>
      <BankReconciliation initialData={data} />
    </div>
  );
}
