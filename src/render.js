// Output formatting. Every row is { tld, status, price } where status is one of:
//   available | taken | reserved | error | no-price | unsupported
// and price is a number (when known) or null. The same rows feed both the
// aligned table and the JSON output.

// Sort order for display: available first, then the markers, then the
// not-gettable statuses (reserved, taken) last.
const STATUS_ORDER = { available: 0, 'no-price': 1, unsupported: 2, error: 3, reserved: 4, taken: 5 };

// SGR color codes for the availability column (green/red/yellow/grey/magenta).
// no-price reads as available; reserved is magenta to read distinct from taken's
// red. Color is opt-in and applied AFTER padding (see fmtCells) so escape bytes
// never enter the column-width math.
const SGR = { available: 32, taken: 31, error: 33, unsupported: 90, reserved: 35 };
function paintAvail(paddedCell, status, on) {
  if (!on) return paddedCell;
  const code = SGR[status === 'no-price' ? 'available' : status];
  return code ? `\x1b[${code}m${paddedCell}\x1b[0m` : paddedCell;
}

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
    case 'reserved':
      return 'reserved';
    case 'taken':
      return 'taken';
    default:
      return status;
  }
}

// Merge one TLD's availability verdict with its price into the final display
// status. The ONLY derived status: an otherwise-available name with no known
// price becomes 'no-price' (still shown as available; the price cell carries the
// difference). reserved/taken/error/unsupported pass through untouched.
export function deriveStatus(availability, price) {
  return availability === 'available' && price == null ? 'no-price' : availability;
}

// price is already number|null by the time it reaches here (see price.js).
function priceCell(price) {
  return price == null ? 'n/a' : `$${price.toFixed(2)}`;
}

// Aligned table. available + no-price are ALWAYS shown (the whole point is
// spotting open names), and so is reserved — surfacing a name that LOOKS open but
// isn't registrable is exactly why the WHOIS cross-check exists. The other
// statuses are opt-in via opts, defaulting to today's behavior (taken hidden,
// error + unsupported shown). opts:
//   { showTaken=false, showError=true, showUnsupported=true, color=false }
export function renderTable(name, rows, opts = {}) {
  const { showTaken = false, showError = true, showUnsupported = true, color = false } = opts;

  const visible = new Set(['available', 'no-price', 'reserved']); // never hideable
  if (showTaken) visible.add('taken');
  if (showError) visible.add('error');
  if (showUnsupported) visible.add('unsupported');
  const shown = sortRows(rows).filter((r) => visible.has(r.status));
  if (shown.length === 0) {
    return `No available extensions found for "${name}".`;
  }

  const header = ['DOMAIN', 'AVAILABILITY', 'PRICE'];
  const body = shown.map((r) => ({
    cells: [`${name}.${r.tld}`, availabilityLabel(r.status), priceCell(r.price)],
    status: r.status,
  }));

  // Widths from the RAW (uncolored) cell strings so color escapes never skew them.
  const widths = header.map((h, c) => Math.max(h.length, ...body.map((row) => row.cells[c].length)));
  const fmtCells = (cells, status, on) =>
    cells
      .map((cell, c) => {
        // left-align text columns, right-align the price column
        const padded = c === 2 ? cell.padStart(widths[c]) : cell.padEnd(widths[c]);
        return c === 1 ? paintAvail(padded, status, on) : padded; // colorize availability only
      })
      .join('  ')
      .trimEnd();

  return [
    fmtCells(header, null, false), // header never colored
    ...body.map((row) => fmtCells(row.cells, row.status, color)),
  ].join('\n');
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
