/**
 * The ONLY file in the web app that reaches across the repo boundary.
 *
 * The lookup engine lives in ../../src — the same modules the `spelunk` CLI runs, so
 * there is exactly one implementation of the availability cascade rather than
 * two that drift. Everything else in web/ imports from here, which means if the
 * build ever fights these out-of-root paths, this is the only file to change.
 *
 * Those modules are plain dependency-free JS with no type declarations, so this
 * file is also where their surface gets typed. The casts below are the contract:
 * if a signature in src/ changes, fix it here and every call site follows.
 *
 * Server-only: src/whois.js opens a raw TCP socket (node:net), so anything
 * importing this must run on the Node runtime — never Edge, never the client.
 */
import "server-only";

import { sweep as sweepJs, mergeRows as mergeRowsJs } from "../../src/scout.js";
import { loadPriceMap as loadPriceMapJs } from "../../src/price.js";
import { parseQuery as parseQueryJs } from "../../src/query.js";
import { resolveTldBase as resolveTldBaseJs } from "../../src/config.js";
import { readEnv as readEnvJs } from "../../src/env.js";

import bundledTlds from "../../data/tlds.json";
import bundledWhois from "../../data/whois.json";

import type { Status } from "./types";

/**
 * Reads a SPELUNK_* environment variable, falling back to the pre-rename
 * DOMAINSCOUT_* name. Routed through this file rather than read directly so the
 * CLI and the deployment can't drift on which names are honored.
 */
export const readEnv = readEnvJs as (suffix: string) => string | undefined;

export type TldMap = Record<string, string | null>;
export type Availability = { tld: string; availability: Status };
export type MergedRow = { tld: string; status: Status; price: number | null };

export type SweepOptions = {
  whoisMap?: Record<string, string>;
  noWhois?: boolean;
  fastlyKey?: string | null;
  concurrency?: number;
  onAvailability?: (row: Availability) => void;
};

/** Fans the RDAP -> WHOIS -> Fastly cascade over a TLD map. Never rejects. */
export const sweep = sweepJs as unknown as (
  name: string,
  tldMap: TldMap,
  options?: SweepOptions,
) => Promise<Availability[]>;

/** Attaches prices and derives `available` + no price -> `no-price`. */
export const mergeRows = mergeRowsJs as unknown as (
  availability: Availability[],
  priceMap?: Record<string, number>,
) => MergedRow[];

/** Always resolves — falls back to a stale cache, then {}. */
export const loadPriceMap = loadPriceMapJs as unknown as (options?: {
  cache?: {
    read(): Promise<{ fetchedAt: number; prices: Record<string, number> } | null>;
    write(prices: Record<string, number>): Promise<void>;
  };
  log?: (message: string) => void;
}) => Promise<Record<string, number>>;

/** Pure and total: `myidea` sweeps, `myidea.com` narrows to one extension. */
export const parseQuery = parseQueryJs as unknown as (
  input: string,
) => { ok: true; name: string; tld: string | null } | { ok: false; message: string };

/** An unknown TLD resolves to a null base, i.e. "no RDAP" — not an error. */
export const resolveTldBase = resolveTldBaseJs as unknown as (
  bundled: TldMap,
  overrides: { disabled: string[]; custom: TldMap },
  tld: string,
) => { base: string | null; known: boolean; disabled: boolean; custom: boolean };

/** { tld: rdapBaseUrl | null } — a null base is resolved by WHOIS at runtime. */
export const TLDS: TldMap = bundledTlds;
/** { tld: whoisServer } */
export const WHOIS: Record<string, string> = bundledWhois;

// The web app deliberately ignores ~/.config/spelunk/config.json: per-user
// TLD overrides are a CLI concept, and there is no "the user" on a shared server.
export const ALL_TLDS = Object.keys(TLDS);
