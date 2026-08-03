import {
  sweep,
  mergeRows,
  parseQuery,
  resolveTldBase,
  TLDS,
  WHOIS,
  ALL_TLDS,
  type Availability,
  type TldMap,
} from "@/lib/domainscout";
import { getPrices } from "@/lib/prices";
import { rateLimit, clientKey } from "@/lib/rate-limit";
import type { Row, ScoutEvent } from "@/lib/types";

// node:net (WHOIS, port 43) rules out the Edge runtime — without it the eight
// RDAP-less TLDs can't be resolved and reserved names read as available.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const input = (url.searchParams.get("q") ?? "").slice(0, 128);

  const limit = rateLimit(clientKey(request.headers));
  if (!limit.ok) {
    return Response.json(
      { message: `That's a lot of searches. Try again in ${limit.retryAfter}s.` },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  // Validate before any network call — parseQuery is the same pure, total
  // parser the CLI uses, so `myidea.com` narrows to one TLD exactly as it does
  // in the terminal.
  const query = parseQuery(input);
  if (!query.ok) {
    return Response.json({ message: query.message }, { status: 400 });
  }

  const { name, tld: onlyTld } = query;

  // Single-TLD mode uses resolveTldBase so an extension we don't bundle still
  // gets a real answer (null base -> WHOIS-primary) instead of being rejected.
  const tldMap: TldMap = onlyTld
    ? { [onlyTld]: resolveTldBase(TLDS, { disabled: [], custom: {} }, onlyTld).base }
    : TLDS;
  const tlds = onlyTld ? [onlyTld] : ALL_TLDS;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (event: ScoutEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          closed = true; // client hung up mid-sweep
        }
      };

      send({ type: "start", name, tlds });

      // Availability and price are independent, so run them concurrently and
      // emit each as it lands. Prices are a separate event precisely so a cold
      // ~15s Porkbun fetch never holds back a verdict that's already known.
      let prices: Record<string, number> = {};

      const pricePromise = getPrices()
        .then((all) => {
          // Porkbun quotes ~1500 TLDs; shipping the lot would be ~10x the size
          // of everything else on the wire. Send only what this sweep asked for.
          prices = Object.fromEntries(
            tlds.filter((t) => all[t] != null).map((t) => [t, all[t]]),
          );
          send({ type: "prices", prices });
        })
        .catch(() => {
          // getPrices already swallows failures; every row just stays priceless.
        });

      const toRow = (row: Availability): Row => {
        const [merged] = mergeRows([row], prices);
        return { ...merged, domain: `${name}.${row.tld}` };
      };

      const sweepPromise = sweep(name, tldMap, {
        whoisMap: WHOIS,
        fastlyKey: process.env.DOMAINSCOUT_FASTLY_KEY ?? null,
        noWhois: Boolean(process.env.DOMAINSCOUT_NO_WHOIS),
        onAvailability: (row: Availability) => send({ type: "row", row: toRow(row) }),
      });

      try {
        await Promise.all([sweepPromise, pricePromise]);
      } catch (err) {
        send({
          type: "error",
          message: err instanceof Error ? err.message : "Something went wrong.",
        });
      }

      send({ type: "done" });
      if (!closed) controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Defeats proxy buffering, which would otherwise deliver the whole
      // stream at once and quietly undo the streaming.
      "X-Accel-Buffering": "no",
    },
  });
}
