// The vocabulary the CLI produces, mirrored for the client.
// `available` and `no-price` are both "you can buy this" — they differ only in
// whether we know the price. `unsupported` means no source could give a
// confident answer; it is never a guess.
export type Status =
  | "available"
  | "no-price"
  | "reserved"
  | "taken"
  | "error"
  | "unsupported";

export type Row = {
  tld: string;
  domain: string;
  status: Status;
  price: number | null;
};

// Server-sent events emitted by /api/scout. The client keys rows by `tld` and
// upserts, so `row` events can arrive in any order and may repeat for the same
// TLD (the Fastly backstop re-emits rows it resolves).
export type ScoutEvent =
  | { type: "start"; name: string; tlds: string[] }
  | { type: "row"; row: Row }
  | { type: "prices"; prices: Record<string, number> }
  | { type: "done" }
  | { type: "error"; message: string };

export const BUYABLE: Status[] = ["available", "no-price"];

export function isBuyable(status: Status) {
  return status === "available" || status === "no-price";
}

// Porkbun is where the prices come from, so the figure on screen matches what
// they'd actually pay at the other end of this link.
export function registerUrl(domain: string) {
  return `https://porkbun.com/checkout/search?q=${encodeURIComponent(domain)}`;
}
