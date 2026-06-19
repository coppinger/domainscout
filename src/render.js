// Output formatting. Every row is { tld, status, price } where status is one of:
//   available | taken | error | no-price | unsupported
// and price is a number (when known) or null. The same rows feed both the
// aligned table and the JSON output.

// Sort order for display: available first, then the markers, then taken last.
const STATUS_ORDER = { available: 0, 'no-price': 1, unsupported: 2, error: 3, taken: 4 };

function sortRows(rows) {
  return [...rows].sort((a, b) => {
    const d = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
    return d !== 0 ? d : a.tld.localeCompare(b.tld);
  });
}

// The availability column. 'available' and 'no-price' are both available — the
// price cell carries the difference (a price vs. "n/a").
function availabilityLabel(status) {
  switch (status) {
    case 'available':
    case 'no-price':
      return 'available';
    case 'unsupported':
      return "can't check";
    case 'error':
      return 'error';
    case 'taken':
      return 'taken';
    default:
      return status;
  }
}

// price is already number|null by the time it reaches here (see price.js).
function priceCell(price) {
  return price == null ? 'n/a' : `$${price.toFixed(2)}`;
}

// Available-only aligned table. Confirmed-taken rows are dropped (the whole
// point is spotting open names); available rows plus error/no-price/unsupported
// markers are kept so options are never silently hidden.
export function renderTable(name, rows) {
  const shown = sortRows(rows).filter((r) => r.status !== 'taken');
  if (shown.length === 0) {
    return `No available extensions found for "${name}".`;
  }

  const header = ['DOMAIN', 'AVAILABILITY', 'PRICE'];
  const body = shown.map((r) => [`${name}.${r.tld}`, availabilityLabel(r.status), priceCell(r.price)]);

  const widths = header.map((h, c) => Math.max(h.length, ...body.map((row) => row[c].length)));
  const fmt = (row) =>
    row
      // left-align text columns, right-align the price column
      .map((cell, c) => (c === 2 ? cell.padStart(widths[c]) : cell.padEnd(widths[c])))
      .join('  ')
      .trimEnd();

  return [fmt(header), ...body.map(fmt)].join('\n');
}

// Machine-readable output: ALL rows (every status), so consumers get the full
// picture including taken/error/unsupported.
export function toJson(name, rows) {
  return JSON.stringify(
    {
      name,
      results: sortRows(rows).map((r) => ({
        domain: `${name}.${r.tld}`,
        tld: r.tld,
        status: r.status,
        price: r.price ?? null,
      })),
    },
    null,
    2,
  );
}
