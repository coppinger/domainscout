// Namespaced environment lookup with a legacy fallback.
//
// The tool was renamed from `domainscout` to `spelunk`, which renamed every
// DOMAINSCOUT_* variable to SPELUNK_*. A user who still has the old name
// exported would otherwise lose that setting SILENTLY: a missing Fastly key
// doesn't error, it just degrades stubborn TLDs to `unsupported`, which reads
// as a normal (if unhelpful) answer. So read the new name first and fall back
// to the old one rather than letting a rename change anyone's verdicts.
//
// An empty string counts as unset — that matches how every call site already
// treated these (`|| null`, `Boolean(...)`, `|| DEFAULT_MODEL`).

const PREFIX = 'SPELUNK_';
const LEGACY_PREFIX = 'DOMAINSCOUT_';

// `suffix` is the part after the prefix, e.g. 'FASTLY_KEY'.
export function readEnv(suffix) {
  return process.env[PREFIX + suffix] || process.env[LEGACY_PREFIX + suffix] || undefined;
}
