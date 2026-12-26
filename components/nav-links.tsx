"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ModuleName } from "@/lib/permissions";

const groups: {
  title: string;
  module?: ModuleName;
  links: { href: string; label: string }[];
}[] = [
  {
    title: "Übersicht",
    links: [
      { href: "/", label: "Dashboard" },
      { href: "/api-keys", label: "API & Integrationen" },
    ],
  },
  {
    title: "Lager",
    module: "STOCK",
    links: [
      { href: "/stock", label: "Bestand" },
      { href: "/items", label: "Artikel" },
      { href: "/warehouses", label: "Lager" },
      { href: "/customer-handovers", label: "Kundenübergaben" },
      { href: "/delivery-notes", label: "Lieferscheine" },
      { href: "/movements", label: "Historie" },
    ],
  },
  {
    title: "Rechnungen",
    module: "INVOICES",
    links: [
      { href: "/offers", label: "Angebote" },
      { href: "/invoices", label: "Rechnungen" },
      { href: "/offene-posten", label: "Offene Posten" },
      { href: "/konten", label: "Kontoübersicht" },
      { href: "/bankabgleich", label: "Bankabgleich" },
      { href: "/reminders", label: "Mahnwesen" },
      { href: "/recurring", label: "Wiederkehrend" },
      { href: "/customers", label: "Kunden" },
      { href: "/software", label: "Software & Dienste" },
      { href: "/export", label: "Export" },
      { href: "/mail-monitoring", label: "Mail-Monitoring" },
    ],
  },
];

export function NavLinks({ isAdmin, modules }: { isAdmin: boolean; modules: ModuleName[] }) {
  const pathname = usePathname();

  const visibleGroups = groups.filter((g) => !g.module || isAdmin || modules.includes(g.module));

  const adminGroup = isAdmin
    ? [
        {
          title: "Verwaltung",
          links: [
            { href: "/synnex", label: "TD SYNNEX" },
            { href: "/settings", label: "Einstellungen" },
            { href: "/users", label: "Benutzer" },
          ],
        },
      ]
    : [];

  return (
    <nav className="flex flex-col gap-4 px-3">
      {[...visibleGroups, ...adminGroup].map((group) => (
        <div key={group.title}>
          <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-400">
            {group.title}
          </p>
          <div className="flex flex-col gap-0.5">
            {group.links.map(({ href, label }) => {
              const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`rounded-lg px-3 py-2 text-sm font-medium ${
                    active
                      ? "bg-blue-50 text-blue-700"
                      : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                  }`}
                >
                  {label}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}
