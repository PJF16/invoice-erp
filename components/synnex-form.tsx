"use client";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { safeFetch } from "@/lib/client-fetch";

export function SynnexForm({
  payload,
  label,
  children,
}: {
  payload: Record<string, string | number>;
  label: string;
  children?: ReactNode;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const fields =
          payload.action === "map"
            ? {
                customerId: data.get("customerId") || null,
                softwareItemId: data.get("softwareItemId") || null,
                purchasePrice: data.get("purchasePrice") ? Number(data.get("purchasePrice")) : null,
              }
            : {};
        setMessage("");
        start(async () => {
          const response = await safeFetch("/api/synnex", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...payload, ...fields }),
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok) {
            setMessage(result.error || "Aktion fehlgeschlagen.");
            return;
          }
          if (result.href) router.push(result.href);
          else {
            setMessage(result.message);
            router.refresh();
          }
        });
      }}
    >
      {children}
      <button
        disabled={pending}
        className="rounded-lg bg-gray-900 px-3 py-2 font-medium text-white hover:bg-gray-700 disabled:opacity-50"
      >
        {pending ? "Bitte warten…" : label}
      </button>
      {message && <span role="status">{message}</span>}
    </form>
  );
}
