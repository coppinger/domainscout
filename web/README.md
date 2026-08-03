# domainscout web

A Next.js frontend over the `domainscout` CLI's lookup engine. It imports
`../src` directly — there is one implementation of the availability cascade, not
two.

## Local development

```sh
npm install
npm run dev          # or: portless run npm run dev
```

## Deploying to Vercel

1. **Root Directory: `web`** — set this in Project Settings → Build & Deployment.
2. **Enable "Include source files outside of the Root Directory"** on the same
   page. Without it, `../src` and `../data` aren't uploaded and the build fails.
3. Node version: `package.json` pins `24.x`, the newest Vercel offers. Leave it —
   the repo root declares `node >= 26`, which Vercel cannot satisfy, but nothing
   this app imports needs it.

### Environment variables (both optional)

| Variable | Effect |
| --- | --- |
| `DOMAINSCOUT_FASTLY_KEY` | Fastly Domain Research token. Fills in ccTLDs whose WHOIS is unparseable (`.de`, `.it`, `.eu`, `.es`). Without it those show "couldn't check". |
| `DOMAINSCOUT_NO_WHOIS` | Escape hatch. Skips WHOIS entirely — only set this if outbound TCP on port 43 turns out to be blocked. |

### Verify WHOIS on a preview deploy before promoting

The availability cascade uses raw TCP on port 43 for the eight TLDs with no RDAP
server (`.co .gg .so .us .eu .de .es .it`) **and** for the reserved-name
cross-check. This works locally and should work on Vercel's Node runtime, but
confirm it on a preview URL rather than assuming:

```sh
curl -N "https://<preview>.vercel.app/api/scout?q=mahi.tv"
```

Expect `"status":"reserved"`. If it says `available`, WHOIS isn't getting
through — the failure is silent by design (every source is fail-soft), so it
won't show up as an error. The fix is to set a Fastly key, which resolves the
same gaps over plain HTTPS.
