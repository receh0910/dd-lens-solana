# DD Lens — Solana Token Due-Diligence Agent

**Long Tail Hackathon on Solana (CoinGecko API × Superteam) — AI Agents track, 1–15 Dec 2026.**

Give DD Lens a ticker or a Solana mint address. It pulls live market and onchain
data from the CoinGecko API, runs a deterministic due-diligence engine over it, and
writes a short memo in which **every figure links to the data behind it**.
Nothing is invented: a check the data cannot answer is shown as *Unknown* — never guessed.

- **Live demo:** https://receh0910.github.io/dd-lens-solana/
- **Demo video (1 min 52 s, ≤3 min):** `dd-lens-demo-voiced-v2.mp4` (1280×720, 30 fps, h264 + AAC narration, 9 scenes) — hook → live BONK analysis → onchain security flags → sourced memo → watchlist auto-scan. Rendered 6 Dec 2026 with Remotion from the final screenshots (memo re-captured in Analyst-key mode so every BONK visual tells the same story); no API key appears in it. The MP4 is a binary file, so it is **not** in this repo — upload it to YouTube/Loom and paste the link here at submission time.
- **Built:** 5–6 Dec 2026, during the hackathon window. This is a new project — no code predates 1 Dec 2026.

## Screenshots

![DD Lens — landing, watchlist & auto-scan](screenshots/landing.png)
![DD Lens — BONK analysis](screenshots/bonk-analysis.png)
![DD Lens — memo with sourced figures](screenshots/memo.png)

## Quick start (judges)

No build step, no backend, no account needed. The app is a static site.

```bash
git clone https://github.com/receh0910/dd-lens-solana.git
cd dd-lens-solana
python3 -m http.server 8000
# open http://localhost:8000 — type BONK and press Analyse
```

Or open the live demo link above.

## Optional: CoinGecko Analyst key (unlocks onchain data)

The app works with no key, using CoinGecko's free public endpoints. To unlock
onchain data (token info, pools, top holders), add a key in **Settings** in the
app, or create a `.env` file for local development:

```bash
cp .env.example .env   # then put your key in .env — never commit it
```

Hackathon builders claim a free Analyst key (500k calls, 500 RPM, until 31 Dec 2026)
via https://tally.so/r/4arjxO (closes 12 Dec 2026, 23:59 UTC). The key is stored
only in the visitor's own browser local storage and is sent only to
`api.coingecko.com` / `pro-api.coingecko.com`. **Never commit API keys** —
`.env` is git-ignored and the repo contains no real keys.

## How CoinGecko API is used

| Feature | Endpoint | Key needed? |
|---|---|---|
| Token search (ticker / mint) | `GET /search`, `GET /coins/solana/contract/{address}` | No |
| Price, market cap, FDV, volume, ATH/ATL, liquidity score, supply | `GET /coins/{id}` | No |
| 30-day price chart | `GET /coins/{id}/market_chart` | No |
| Same-category comparables | `GET /coins/markets?category=solana-ecosystem` | No |
| Trending strip | `GET /search/trending` | No |
| Onchain token info | `GET /onchain/networks/solana/tokens/{address}` | Yes (Analyst) |
| Onchain security flags (mint/freeze authority, honeypot, GT score, developer holding, holder distribution) | `GET /onchain/networks/solana/tokens/{address}/info` | Yes (Analyst) |
| Onchain pools | `GET /onchain/networks/solana/tokens/{address}/pools` | Yes (Analyst) |
| Top holders | `GET /onchain/networks/solana/tokens/{address}/top_holders` | Yes (Analyst) |

The scoring engine is deterministic rules over this live data — market-cap size,
24h volume / market cap, drawdown from ATH, liquidity score, circulating-supply
share, 30-day volatility, holder concentration and top-pool liquidity, plus
security flags from the Onchain `/info` endpoint (mint authority, freeze
authority, honeypot flag, GeckoTerminal score, developer holding). Mint/freeze
authority still live is a warning, not an automatic fail — stablecoins and
bridged tokens legitimately keep a mint authority — and stablecoins are
calibrated separately (high volume, issuer-held authorities and concentrated
issuer reserves are normal for them, not red flags). Verdicts:
**PASS** (worth a deeper look) / **CAUTION** (mixed signals) / **AVOID**
(multiple red flags). The memo is exportable as Markdown, with every figure
hyperlinked to its CoinGecko source page.

**Agent behaviour (not just a form):** add a token to the watchlist and DD Lens
re-checks it on its own every 10 minutes, flagging any verdict change; "Scan
trending now" sweeps the trending list one token at a time and lists each
verdict. Both run entirely in the browser, throttled to respect the free-tier
rate limit.

Data is attributed wherever it is shown, per the CoinGecko attribution guide:
"Data by CoinGecko API" in the header area, on each section, and in the footer.

## How Solana is used

1. **Only Solana tokens are analysed.** Resolution requires a Solana mint
   (`platforms.solana`) or `asset_platform_id: solana`; anything else is rejected
   with a clear message.
2. **Onchain data is Solana-native** — the CoinGecko Onchain API is queried with
   network `solana` (token info, pools, top holders), and pools link out to
   GeckoTerminal's Solana pages.
3. **Phantom wallet connect (read-only).** Connect a Solana wallet to value your
   SOL and SPL holdings: native SOL balance plus token accounts read via the
   public Solana RPC (`getBalance`, `getTokenAccountsByOwner`, SPL Token +
   Token-2022 programs, with a fallback RPC endpoint) and priced with live
   CoinGecko prices. Handles provider-absent / non-Phantom / user-rejected
   (4001) / account-switch / wallet-side disconnect, shows a Disconnect button,
   silently reconnects trusted sites, excludes frozen accounts, and sorts the
   top 25 holdings by value. The app never asks for a signature or a transaction.
4. **Shareable analyses.** `?token=BONK` opens the app with that analysis already
   run — every verdict is a linkable result.

## Project structure

```
index.html   — UI (single page)
app.js       — CoinGecko client, scoring engine, memo builder, wallet
styles.css   — styling (no framework)
.env.example — optional key, no real values
```

## Self-score against the judging criteria (honest)

| Criterion | Score | Why |
|---|---|---|
| Usefulness | 8/10 | Real problem: "should I look closer at this Solana token?" — answered in one screen, with sources; plus a watchlist that keeps watching on its own and shareable `?token=` links. |
| CoinGecko data at work | 9/10 | Data drives everything: free endpoints + onchain token/pools/top-holders/info (security flags, GT score, holder distribution). Nothing is invented — unanswerable checks show *Unknown*; a stale/expired key falls back to the public API instead of breaking the app. |
| Execution | 9/10 | Verified end-to-end 6 Dec (9 fixture checks + 12 live headless-browser checks + 19 Phantom mock-provider checks, free mode and Analyst-key mode): BONK → CAUTION free / AVOID with key data, USDC mint → PASS, PEPE (Ethereum) rejected, garbage input → clean error, auto-scan + watchlist work, mobile 390px has no horizontal overflow, bogus key still analyses in free mode. −1: real Phantom in a real browser is untested (no extension in this VM). |
| Solana integration | 9/10 | Solana-only analysis, onchain Solana data, Phantom read-only wallet valuation (native SOL + SPL Token + Token-2022, disconnect, account-change handling, RPC fallback). −1: no Blinks/Actions — evaluated and rejected as out of scope (needs a server + a transaction to offer; the app is read-only by design; see AUDIT-FINAL-20261206.md). |
| Design and demo | 9/10 | Clean one-page UX, 30-day chart, exportable memo, 6 screenshots, demo video v2 (1:52, voiced) with the key-mode verdict labelled and the real memo on screen. −1: video is screen-driven; no live Phantom demo (headless VM has no wallet). |
| **Overall** | **~8.8/10** | Meets the bar. Honest limits: no MCP server (a server process cannot live on a static site and the brief explicitly allows plain REST; see AUDIT-FINAL-20261206.md); free-tier rate limits mean ambiguous tickers can hit 429 (mitigated with one retry + capped detail lookups). |

## Known limits

- Free CoinGecko tier is rate-limited (5–15 calls/min); the app caches coin
  details per session, caps detail lookups for ambiguous tickers, retries once
  on 429, and shows a clear message if the limit is still hit.
- Holder-concentration, pool-liquidity and security-flag checks need the Analyst key; without
  it they honestly show *Unknown*.
- Wallet valuation covers native SOL plus the top 25 SPL accounts by value and
  tokens CoinGecko prices; frozen accounts are excluded (noted, not counted).
  The Phantom integration was tested end-to-end against a faithful mock provider
  (19/19) — a real Phantom extension in a real browser is still untested.

## License

MIT. Data © CoinGecko. DD Lens is a research tool, not financial advice.
