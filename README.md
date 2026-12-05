# DD Lens — Solana Token Due-Diligence Agent

**Long Tail Hackathon on Solana (CoinGecko API × Superteam) — AI Agents track, 1–15 Dec 2026.**

Give DD Lens a ticker or a Solana mint address. It pulls live market and onchain
data from the CoinGecko API, runs a deterministic due-diligence engine over it, and
writes a short memo in which **every figure links to the data behind it**.
Nothing is invented: a check the data cannot answer is shown as *Unknown* — never guessed.

- **Live demo:** https://receh0910.github.io/dd-lens-solana/ *(GitHub Pages — enable in repo Settings → Pages if the link is not live yet)*
- **Demo video (≤3 min):** *(link added before submission — recorded from the live demo)*
- **Built:** 5–6 Dec 2026, during the hackathon window. No code predates 1 Dec 2026.

## Screenshots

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
| Onchain pools | `GET /onchain/networks/solana/tokens/{address}/pools` | Yes (Analyst) |
| Top holders | `GET /onchain/networks/solana/tokens/{address}/top_holders` | Yes (Analyst) |

The scoring engine is deterministic rules over this live data — market-cap size,
24h volume / market cap, drawdown from ATH, liquidity score, circulating-supply
share, 30-day volatility, holder concentration and top-pool liquidity. Verdicts:
**PASS** (worth a deeper look) / **CAUTION** (mixed signals) / **AVOID**
(multiple red flags). The memo is exportable as Markdown, with every figure
hyperlinked to its CoinGecko source page.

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
   SPL holdings: token accounts are read via the public Solana RPC
   (`getTokenAccountsByOwner`) and priced with live CoinGecko prices. The app
   never asks for a signature or a transaction.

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
| Usefulness | 8/10 | Real problem: "should I look closer at this Solana token?" — answered in one screen, with sources. |
| CoinGecko data at work | 8/10 | Data drives everything; onchain mode unlocks the deep checks. Free-mode still fully works. |
| Execution | 8/10 | Verified end-to-end 5 Dec (jsdom + live API): BONK → CAUTION/13 checks, USDC mint → PASS, garbage → clean error. |
| Solana integration | 8/10 | Solana-only analysis, onchain Solana data, Phantom read-only wallet valuation. |
| Design and demo | 7/10 | Clean one-page UX, 30-day chart, exportable memo. Demo video recorded from the live demo. |
| **Overall** | **~8/10** | Meets the bar; onchain depth depends on the Analyst key (applied for 5 Dec). |

## Known limits

- Free CoinGecko tier is rate-limited (5–15 calls/min); the app caches coin
  details per session and shows a clear message on HTTP 429.
- Holder-concentration and pool-liquidity checks need the Analyst key; without
  it they honestly show *Unknown*.
- Wallet valuation covers the first 25 SPL accounts and tokens CoinGecko prices.

## License

MIT. Data © CoinGecko. DD Lens is a research tool, not financial advice.
