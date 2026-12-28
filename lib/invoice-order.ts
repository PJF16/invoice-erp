type InvoiceKey = { id: string; number: string | null; issueDate: Date };

const numbers = new Intl.Collator("de-AT", { numeric: true });

export function compareInvoices(sort: string) {
  const direction = sort === "date_desc" ? -1 : 1;
  return (a: InvoiceKey, b: InvoiceKey) => {
    // Gleicher Kalendertag wie in formatDate, unabhängig von der Uhrzeit.
    if (sort !== "number") {
      const day = a.issueDate.getFullYear() - b.issueDate.getFullYear()
        || a.issueDate.getMonth() - b.issueDate.getMonth()
        || a.issueDate.getDate() - b.issueDate.getDate();
      if (day) return direction * day;
    }
    // Entwürfe folgen den nummerierten Belegen der jeweiligen Gruppe.
    if ((a.number === null) !== (b.number === null)) return a.number === null ? 1 : -1;
    const number = numbers.compare(a.number ?? "", b.number ?? "");
    return direction * number || b.id.localeCompare(a.id);
  };
}
