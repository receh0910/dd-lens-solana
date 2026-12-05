/* DD Lens — Solana Token Due-Diligence Agent
 * Data: CoinGecko API (free public endpoints work with no key;
 * onchain endpoints need the complimentary Analyst key).
 * Scoring engine: deterministic rules over live data. Nothing is invented:
 * a check that cannot be answered from data is shown as "Unknown", never guessed.
 * Not financial advice.
 */
'use strict';

const CG_PUBLIC = 'https://api.coingecko.com/api/v3';
const CG_PRO = 'https://pro-api.coingecko.com/api/v3';
const SOL_RPC_ENDPOINTS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com',
];
const LS_KEY = 'ddlens_cg_key';

const $ = (id) => document.getElementById(id);
const fmtUSD = (n, dp = 2) => {
  if (n == null || isNaN(n)) return '—';
  // Small prices need more decimals; keep minimumFractionDigits <= maximumFractionDigits.
  const max = (n !== 0 && Math.abs(n) < 1) ? 8 : dp;
  const min = Math.min(dp, max);
  return '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: max, minimumFractionDigits: min });
};
const fmtNum = (n) => n == null || isNaN(n) ? '—' : Number(n).toLocaleString('en-US');
const fmtPct = (n) => n == null || isNaN(n) ? '—' : (n > 0 ? '+' : '') + n.toFixed(2) + '%';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cgCoinUrl = (id) => `https://www.coingecko.com/en/coins/${encodeURIComponent(id)}`;

function getKey() { try { return localStorage.getItem(LS_KEY) || ''; } catch { return ''; } }

/* One fetch helper. Without a key it uses the free public API; with a key it
 * uses the Pro base + header (needed for onchain endpoints). */
async function cg(path, { needKey = false } = {}) {
  const key = getKey();
  if (needKey && !key) { const e = new Error('API key required for onchain data'); e.code = 'NO_KEY'; throw e; }
  const base = key ? CG_PRO : CG_PUBLIC;
  // Free tier is 5–15 calls/min: on a 429, wait once and retry instead of
  // failing the whole analysis immediately.
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(base + path, { headers: key ? { 'x-cg-pro-api-key': key } : {} });
    if (res.status === 429 && attempt === 0) { await new Promise((r) => setTimeout(r, 6000)); continue; }
    if (res.status === 401 && key) {
      // A stale/expired key must not break the whole app: onchain endpoints
      // genuinely need the key, but free endpoints can fall back to the
      // public API without it (and the user can fix the key in Settings).
      if (needKey) { const e = new Error('CoinGecko API key rejected (HTTP 401). Check the key in Settings — free data still works.'); e.code = 401; throw e; }
      const pub = await fetch(CG_PUBLIC + path);
      if (!pub.ok) { const e = new Error(`CoinGecko ${pub.status} on ${path}`); e.code = pub.status; e.path = path; throw e; }
      return pub.json();
    }
    if (!res.ok) {
      const e = new Error(`CoinGecko ${res.status} on ${path}`);
      e.code = res.status; e.path = path; throw e;
    }
    return res.json();
  }
}

const isMint = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s || '');

/* Session cache for coin details (saves free-tier rate-limit budget). */
const detailCache = new Map();
async function coinDetail(id) {
  if (detailCache.has(id)) return detailCache.get(id);
  const d = await cg(`/coins/${id}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false`);
  detailCache.set(id, d);
  return d;
}

/* A coin counts as Solana if it has a Solana mint, if CoinGecko marks its
 * asset platform as Solana, or if it IS the native SOL coin (id "solana",
 * which has no mint address and no platform entry). */
const isSolanaCoin = (d) => !!d && ((d.platforms && d.platforms.solana) || d.asset_platform_id === 'solana' || d.id === 'solana');

/* Resolve user input (ticker or mint) to a CoinGecko coin that lives on Solana. */
async function resolveToken(query) {
  const q = query.trim();
  if (!q) throw new Error('Enter a ticker or a Solana mint address.');
  if (isMint(q)) {
    // Contract lookup is free and works for most Solana tokens.
    try {
      const coin = await cg(`/coins/solana/contract/${q}`);
      if (coin && coin.id) return { coin, mint: q };
    } catch { /* fall through to search-by-mint below */ }
    const s = await cg(`/search?query=${encodeURIComponent(q)}`);
    if (s.coins && s.coins.length) {
      const c = await coinDetail(s.coins[0].id);
      return { coin: c, mint: q };
    }
    throw new Error('Mint address not found on CoinGecko. Check the address and try again.');
  }
  const s = await cg(`/search?query=${encodeURIComponent(q)}`);
  const cands = (s.coins || []).slice(0, 5);
  if (!cands.length) throw new Error(`No token found for "${q}".`);
  // Prefer an exact-symbol match, then the highest-ranked candidate that is on Solana.
  // Detail lookups are capped (free CoinGecko tier is rate-limited) and cached per session.
  for (const c of cands) {
    if (c.symbol && c.symbol.toLowerCase() === q.toLowerCase()) {
      const d = await coinDetail(c.id);
      if (isSolanaCoin(d)) return { coin: d, mint: d.platforms?.solana || null };
    }
  }
  // Second pass: first two other candidates that live on Solana. Capped at
  // two detail lookups — the free tier is 5–15 calls/min, and an ambiguous
  // ticker must not burn the whole budget before the analysis even starts.
  for (const c of cands.slice(0, 2)) {
    const d = await coinDetail(c.id);
    if (isSolanaCoin(d)) return { coin: d, mint: d.platforms?.solana || null };
  }
  throw new Error(`"${q}" exists on CoinGecko but not as a Solana token. DD Lens only analyses Solana tokens.`);
}

async function fetchExtras(coin) {
  const out = { chart: null, comparables: [], onchain: null, onchainNote: '' };
  try { out.chart = await cg(`/coins/${coin.id}/market_chart?vs_currency=usd&days=30&interval=daily`); } catch { /* chart optional */ }
  try {
    const list = await cg(`/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=6&page=1&price_change_percentage=24h,7d`);
    out.comparables = (list || []).filter((c) => c.id !== coin.id).slice(0, 5);
  } catch { /* comparables optional */ }
  return out;
}

/* Onchain data — only attempted when an Analyst key is present. Every call is
 * defensive: a missing endpoint is reported as unavailable, never faked. */
async function fetchOnchain(mint) {
  if (!mint) return { note: 'No Solana mint address for this token, so onchain lookup is not possible.' };
  if (!getKey()) return { note: 'Onchain data needs a CoinGecko Analyst API key (free for hackathon builders). Add it in Settings — free endpoints are used meanwhile, nothing is guessed.' };
  const out = { token: null, pools: [], holders: null, info: null, note: '' };
  try { out.token = await cg(`/onchain/networks/solana/tokens/${mint}`, { needKey: true }); } catch (e) { out.note = `Token info unavailable (${e.message}).`; }
  try { out.info = await cg(`/onchain/networks/solana/tokens/${mint}/info`, { needKey: true }); } catch { /* security flags optional */ }
  try {
    const p = await cg(`/onchain/networks/solana/tokens/${mint}/pools`, { needKey: true });
    out.pools = (p && p.data) || [];
  } catch { /* pools optional */ }
  try {
    const h = await cg(`/onchain/networks/solana/tokens/${mint}/top_holders`, { needKey: true });
    // Response shape: { data: { attributes: { holders: [{ rank, address, percentage, ... }] } } }
    const list = h && h.data && h.data.attributes && h.data.attributes.holders;
    out.holders = Array.isArray(list) ? list : null;
  } catch { out.holders = null; }
  return out;
}

/* ---- Deterministic scoring engine ---------------------------------------
 * Rules (documented, no LLM, no invented numbers):
 *  drawdown from ATH, 24h volume / market cap, liquidity score, 30d volatility,
 *  market-cap size, circulating-supply share, holder concentration (onchain),
 *  top-pool liquidity (onchain), mint/freeze authority, honeypot flag,
 *  GeckoTerminal score and developer holding (onchain /info).
 *  Mint/freeze authority still live is a warning, not an automatic fail —
 *  stablecoins and bridged tokens legitimately keep a mint authority.
 *  Verdict: AVOID if >=2 bad, or 1 bad + >=2 warn. CAUTION if >=1 bad or >=3 warn.
 *  Otherwise PASS ("worth a deeper look"). Always: not financial advice. */
function buildChecks(coin, chart, onchain) {
  const md = coin.market_data || {};
  const checks = [];
  const add = (label, value, verdict, source, sourceUrl) => checks.push({ label, value, verdict, source, sourceUrl });

  const mcap = md.market_cap && md.market_cap.usd;
  const fdv = md.fully_diluted_valuation && md.fully_diluted_valuation.usd;
  const vol24 = md.total_volume && md.total_volume.usd;
  const price = md.current_price && md.current_price.usd;
  // Stablecoins are calibrated differently: constant high volume, issuer-held
  // mint/freeze powers and concentrated issuer reserves are normal for them,
  // not red flags. Detect by category, or by a $1 peg + flat 30d + big cap.
  const isStable = ((coin.categories || []).some((c) => /stablecoin/i.test(c))) ||
    (price != null && Math.abs(price - 1) < 0.05 && md.price_change_percentage_30d != null &&
      Math.abs(md.price_change_percentage_30d) < 2 && mcap != null && mcap > 1e8);
  const ath = md.ath && md.ath.usd;
  const drawdown = (ath && price) ? (price / ath - 1) * 100 : null;
  add('Market cap', fmtUSD(mcap, 0), mcap == null ? 'unknown' : mcap < 1e5 ? 'bad' : mcap < 1e6 ? 'warn' : 'good',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  add('Fully diluted valuation', fmtUSD(fdv, 0), fdv && mcap && fdv / mcap > 10 ? 'warn' : 'info',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  const volRatio = (vol24 && mcap) ? vol24 / mcap * 100 : null;
  add('24h volume / market cap', volRatio == null ? '—' : volRatio.toFixed(2) + '%',
    volRatio == null ? 'unknown' : isStable ? (volRatio < 1 ? 'warn' : 'good') : volRatio < 1 ? 'warn' : volRatio > 50 ? 'warn' : 'good',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  add('Price change 24h', fmtPct(md.price_change_percentage_24h), 'info', 'CoinGecko coin data', cgCoinUrl(coin.id));
  add('Price change 7d', fmtPct(md.price_change_percentage_7d), 'info', 'CoinGecko coin data', cgCoinUrl(coin.id));
  add('Price change 30d', fmtPct(md.price_change_percentage_30d),
    md.price_change_percentage_30d != null && md.price_change_percentage_30d < -50 ? 'warn' : 'info',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  add('Drawdown from all-time high', drawdown == null ? '—' : fmtPct(drawdown),
    drawdown == null ? 'unknown' : drawdown < -90 ? 'bad' : drawdown < -70 ? 'warn' : 'good',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  const liq = md.liquidity_score;
  add('CoinGecko liquidity score', liq == null ? '—' : Number(liq).toFixed(1) + ' / 100',
    liq == null ? 'unknown' : liq < 20 ? 'bad' : liq < 60 ? 'warn' : 'good',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  const circ = md.circulating_supply, tot = md.total_supply;
  const circShare = (circ && tot) ? circ / tot * 100 : null;
  add('Circulating supply share', circShare == null ? '—' : circShare.toFixed(1) + '% of total supply',
    circShare == null ? 'unknown' : circShare < 10 ? 'bad' : circShare < 50 ? 'warn' : 'good',
    'CoinGecko coin data', cgCoinUrl(coin.id));
  let vola = null;
  if (chart && chart.prices && chart.prices.length > 5) {
    const ps = chart.prices.map((p) => p[1]);
    const hi = Math.max(...ps), lo = Math.min(...ps);
    vola = (hi - lo) / ps[ps.length - 1] * 100;
  }
  add('30-day price range (high−low)', vola == null ? '—' : vola.toFixed(0) + '% of current price',
    vola == null ? 'unknown' : vola > 100 ? 'warn' : 'good',
    'CoinGecko 30d market chart', cgCoinUrl(coin.id));
  add('Market-cap rank', coin.market_cap_rank ? '#' + coin.market_cap_rank : '—', 'info',
    'CoinGecko coin data', cgCoinUrl(coin.id));

  // Onchain checks — only from real onchain data, otherwise Unknown.
  // Holder concentration: prefer the top_holders list; fall back to the
  // distribution in the /info endpoint (same source, same data).
  const oc = onchain || {};
  const infoAttrs = (oc.info && oc.info.data && oc.info.data.attributes) || null;
  let top10 = null;
  if (oc.holders && Array.isArray(oc.holders) && oc.holders.length) {
    top10 = oc.holders.slice(0, 10).reduce((a, h) => a + Number(h.percentage ?? 0), 0);
  } else if (infoAttrs && infoAttrs.holders && infoAttrs.holders.distribution_percentage) {
    top10 = Number(infoAttrs.holders.distribution_percentage.top_10);
    if (isNaN(top10)) top10 = null;
  }
  add('Top-10 holders share', top10 == null ? 'Unknown — needs Analyst key' : top10.toFixed(1) + '%',
    top10 == null ? 'unknown' : isStable ? (top10 > 80 ? 'bad' : top10 > 60 ? 'warn' : 'good') : top10 > 50 ? 'bad' : top10 > 30 ? 'warn' : 'good',
    'CoinGecko Onchain — top holders', `https://www.geckoterminal.com/solana/tokens/${coin.platforms?.solana || ''}`);
  if (oc.pools && oc.pools.length) {
    const top = oc.pools[0];
    const reserve = top?.attributes?.reserve_in_usd;
    add('Top pool liquidity', reserve != null ? fmtUSD(reserve, 0) : '—',
      reserve == null ? 'unknown' : reserve < 5e4 ? 'bad' : reserve < 2.5e5 ? 'warn' : 'good',
      'CoinGecko Onchain — pools', `https://www.geckoterminal.com/solana/tokens/${coin.platforms?.solana || ''}`);
  } else {
    add('Top pool liquidity', 'Unknown — needs Analyst key', 'unknown',
      'CoinGecko Onchain (key-gated)', 'https://docs.coingecko.com/reference/onchain-tokens-pools');
  }
  // Security flags from the Onchain /info endpoint (key-gated).
  // Mint/freeze authority still live is a warning, not an automatic fail:
  // stablecoins and bridged tokens legitimately keep a mint authority.
  const secSrc = 'CoinGecko Onchain — token info';
  const secUrl = 'https://docs.coingecko.com/reference/token-info-contract-address';
  if (infoAttrs) {
    const mintAuth = infoAttrs.mint_authority; // "no" = renounced, otherwise an address, null = unknown
    add('Mint authority', mintAuth === 'no' ? 'Renounced — supply cannot grow' : mintAuth ? (isStable ? 'Live — expected for stablecoins (issuer mints/burns supply)' : 'Still live — issuer can mint more supply') : 'Unknown',
      mintAuth === 'no' ? 'good' : mintAuth ? (isStable ? 'info' : 'warn') : 'unknown', secSrc, secUrl);
    const freezeAuth = infoAttrs.freeze_authority;
    add('Freeze authority', freezeAuth === 'no' ? 'None — nobody can freeze your balance' : freezeAuth ? (isStable ? 'Live — expected for stablecoins (issuer can freeze illicit funds)' : 'Still live — holders can be frozen') : 'Unknown',
      freezeAuth === 'no' ? 'good' : freezeAuth ? (isStable ? 'info' : 'warn') : 'unknown', secSrc, secUrl);
    const honey = infoAttrs.is_honeypot; // "yes" | "no" | "unknown"
    add('Honeypot flag', honey === 'no' ? 'No honeypot flag' : honey === 'yes' ? 'Flagged as a honeypot' : 'Unknown',
      honey === 'no' ? 'good' : honey === 'yes' ? 'bad' : 'unknown', secSrc, secUrl);
    const gt = infoAttrs.gt_score;
    add('GeckoTerminal score', gt == null ? 'Unknown' : Number(gt).toFixed(0) + ' / 100',
      gt == null ? 'unknown' : gt >= 70 ? 'good' : gt >= 40 ? 'warn' : 'bad', secSrc, secUrl);
    const devHold = infoAttrs.developer_holding_percentage;
    add('Developer holding', devHold == null ? 'Unknown' : Number(devHold).toFixed(1) + '% of supply',
      devHold == null ? 'unknown' : devHold > 20 ? 'bad' : devHold > 10 ? 'warn' : 'good', secSrc, secUrl);
  } else {
    add('Mint authority', 'Unknown — needs Analyst key', 'unknown', secSrc, secUrl);
    add('Freeze authority', 'Unknown — needs Analyst key', 'unknown', secSrc, secUrl);
    add('Honeypot flag', 'Unknown — needs Analyst key', 'unknown', secSrc, secUrl);
    add('GeckoTerminal score', 'Unknown — needs Analyst key', 'unknown', secSrc, secUrl);
    add('Developer holding', 'Unknown — needs Analyst key', 'unknown', secSrc, secUrl);
  }

  const bad = checks.filter((c) => c.verdict === 'bad').length;
  const warn = checks.filter((c) => c.verdict === 'warn').length;
  const verdict = (bad >= 2 || (bad >= 1 && warn >= 2)) ? 'avoid' : (bad >= 1 || warn >= 3) ? 'caution' : 'pass';
  return { checks, verdict, bad, warn };
}

/* ---- Rendering ---------------------------------------------------------- */
let currentMemoMd = '';
let currentCoin = null;

function badge(v) {
  const map = { good: 'good', warn: 'warn', bad: 'bad', info: 'info', unknown: 'unknown' };
  const label = { good: 'OK', warn: 'Watch', bad: 'Risk', info: 'Info', unknown: 'Unknown' }[v] || v;
  return `<span class="badge ${map[v] || 'info'}">${label}</span>`;
}

function renderChart(chart) {
  const el = $('chart');
  if (!chart || !chart.prices || chart.prices.length < 2) { el.innerHTML = '<p class="muted">Chart unavailable.</p>'; return; }
  const pts = chart.prices;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minY = Math.min(...ys), maxY = Math.max(...ys), span = (maxY - minY) || 1;
  const W = 640, H = 180, P = 8;
  const path = pts.map((p, i) => {
    const x = P + (i / (pts.length - 1)) * (W - 2 * P);
    const y = H - P - ((p[1] - minY) / span) * (H - 2 * P);
    return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const first = ys[0], last = ys[ys.length - 1];
  const up = last >= first;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto" role="img" aria-label="30-day price chart">
    <path d="${path}" fill="none" stroke="${up ? '#4ade80' : '#f87171'}" stroke-width="2"/></svg>
    <p class="muted">30d range: ${fmtUSD(minY)} – ${fmtUSD(maxY)} · ${up ? 'up' : 'down'} ${fmtPct((last / first - 1) * 100)} over 30 days</p>`;
}

function renderResults(coin, mint, extras, onchain, scored) {
  const md = coin.market_data || {};
  const price = md.current_price?.usd;
  const chg24 = md.price_change_percentage_24h;
  $('results').classList.remove('hidden');
  $('coinHead').innerHTML = `<div class="coin-head">
      <img src="${esc(coin.image?.large || coin.image?.small || '')}" alt="${esc(coin.name)}" onerror="this.style.display='none'">
      <div><h2 style="margin:0">${esc(coin.name)} (${esc((coin.symbol || '').toUpperCase())})</h2>
      <p class="muted" style="margin:2px 0">Rank #${coin.market_cap_rank ?? '—'} · ${esc((coin.categories || []).slice(0, 3).join(', ') || 'Solana token')}
      · <a href="${cgCoinUrl(coin.id)}" target="_blank" rel="noopener">CoinGecko page</a>${mint ? ` · <a href="https://www.geckoterminal.com/solana/tokens/${mint}" target="_blank" rel="noopener">GeckoTerminal</a>` : ''}</p></div>
      <div style="margin-left:auto;text-align:right"><div class="price">${fmtUSD(price)}</div>
      <div class="chg ${chg24 >= 0 ? 'up' : 'down'}">${fmtPct(chg24)} (24h)</div></div>
    </div>
    <div class="kv">
      <div><div class="k">Market cap</div><div class="v">${fmtUSD(md.market_cap?.usd, 0)}</div></div>
      <div><div class="k">24h volume</div><div class="v">${fmtUSD(md.total_volume?.usd, 0)}</div></div>
      <div><div class="k">FDV</div><div class="v">${fmtUSD(md.fully_diluted_valuation?.usd, 0)}</div></div>
      <div><div class="k">ATH</div><div class="v">${fmtUSD(md.ath?.usd)}</div></div>
      <div><div class="k">Circulating supply</div><div class="v">${fmtNum(md.circulating_supply)}</div></div>
      <div><div class="k">Total supply</div><div class="v">${fmtNum(md.total_supply)}</div></div>
    </div>`;
  $('chartSrc').href = cgCoinUrl(coin.id);
  renderChart(extras.chart);

  const v = scored.verdict;
  const vTitle = v === 'pass' ? 'PASS — worth a deeper look' : v === 'caution' ? 'CAUTION — mixed signals' : 'AVOID — multiple red flags';
  const vBody = v === 'pass'
    ? 'No hard red flags in the live data. This is not a buy signal — verify the team, the tokenomics and the onchain holders before any decision.'
    : v === 'caution'
      ? 'Some checks warn. Read the flagged rows below before deciding — the risk is specific, not generic.'
      : 'Several checks flag serious risk (illiquidity, heavy drawdown, dilution or concentration). Treat as high-risk until those facts change.';
  $('verdict').className = `verdict ${v}`;
  $('verdict').innerHTML = `<h2>${vTitle}</h2><p>${vBody}</p><p class="muted">${scored.bad} risk flag(s) · ${scored.warn} watch flag(s) · ${scored.checks.length} checks · Deterministic rules over live CoinGecko data — not financial advice.</p>`;

  $('checks').querySelector('tbody').innerHTML = scored.checks.map((c) => `<tr>
    <td>${esc(c.label)}</td><td>${esc(c.value)}</td><td>${badge(c.verdict)}</td>
    <td><a href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">${esc(c.source)}</a></td></tr>`).join('');

  $('comparables').innerHTML = extras.comparables.length
    ? `<table><thead><tr><th>Token</th><th>Price</th><th>Market cap</th><th>24h</th><th>7d</th></tr></thead><tbody>${
      extras.comparables.map((c) => `<tr><td><a href="${cgCoinUrl(c.id)}" target="_blank" rel="noopener">${esc(c.name)} (${esc(c.symbol.toUpperCase())})</a></td><td>${fmtUSD(c.current_price)}</td><td>${fmtUSD(c.market_cap, 0)}</td><td class="chg ${c.price_change_percentage_24h >= 0 ? 'up' : 'down'}">${fmtPct(c.price_change_percentage_24h)}</td><td class="chg ${c.price_change_percentage_7d_in_currency >= 0 ? 'up' : 'down'}">${fmtPct(c.price_change_percentage_7d_in_currency)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="muted">Comparables unavailable.</p>';

  const oc = onchain || {};
  const infoAttrs = (oc.info && oc.info.data && oc.info.data.attributes) || null;
  $('onchain').innerHTML = `
    <p><strong>Network:</strong> Solana · <strong>Mint:</strong> <code>${esc(mint || '—')}</code></p>
    ${oc.note ? `<p class="muted">${esc(oc.note)}</p>` : ''}
    ${oc.token?.data?.attributes ? `<p>Onchain name: ${esc(oc.token.data.attributes.name || '')} · FDV (onchain): ${fmtUSD(oc.token.data.attributes.fdv_usd, 0)} · Market cap (onchain): ${fmtUSD(oc.token.data.attributes.market_cap_usd, 0)}</p>` : ''}
    ${infoAttrs ? `<p><strong>Security:</strong> mint authority ${infoAttrs.mint_authority === 'no' ? 'renounced ✓' : infoAttrs.mint_authority ? 'live ⚠' : 'unknown'} · freeze authority ${infoAttrs.freeze_authority === 'no' ? 'none ✓' : infoAttrs.freeze_authority ? 'live ⚠' : 'unknown'} · honeypot: ${esc(String(infoAttrs.is_honeypot ?? 'unknown'))} · GT score ${infoAttrs.gt_score != null ? Number(infoAttrs.gt_score).toFixed(0) + '/100' : '—'}${infoAttrs.gt_verified ? ' · GT Verified ✓' : ''}</p>` : ''}
    ${oc.pools?.length ? `<p>Top pool: <a href="https://www.geckoterminal.com/solana/pools/${esc(oc.pools[0].id)}" target="_blank" rel="noopener">${esc(oc.pools[0].attributes?.name || oc.pools[0].id)}</a> — liquidity ${fmtUSD(oc.pools[0].attributes?.reserve_in_usd, 0)}</p>` : '<p class="muted">Pool data unavailable (needs Analyst key).</p>'}
    ${oc.holders ? `<p>Top holders loaded (${Array.isArray(oc.holders) ? oc.holders.length : '—'} entries).</p>` : '<p class="muted">Top-holder data unavailable (needs Analyst key).</p>'}
    <p class="src">Source: <a href="https://docs.coingecko.com/reference/onchain-introduction" target="_blank" rel="noopener">CoinGecko Onchain API</a> · Pools on <a href="https://www.geckoterminal.com/" target="_blank" rel="noopener">GeckoTerminal</a></p>`;

  buildMemo(coin, mint, scored);
}

function buildMemo(coin, mint, scored) {
  const md = coin.market_data || {};
  const v = scored.verdict;
  const title = v === 'pass' ? 'PASS — worth a deeper look' : v === 'caution' ? 'CAUTION — mixed signals' : 'AVOID — multiple red flags';
  const lines = scored.checks.map((c) => `- ${c.label}: ${c.value} [${c.source}](${c.sourceUrl}) — ${c.verdict.toUpperCase()}`).join('\n');
  currentMemoMd = `# Due-diligence memo: ${coin.name} (${(coin.symbol || '').toUpperCase()})\n\n` +
    `**Verdict: ${title}** — ${scored.bad} risk flag(s), ${scored.warn} watch flag(s) across ${scored.checks.length} checks.\n\n` +
    `Price: [${fmtUSD(md.current_price?.usd)}](${cgCoinUrl(coin.id)}) · 24h: ${fmtPct(md.price_change_percentage_24h)} · ` +
    `Market cap: [${fmtUSD(md.market_cap?.usd, 0)}](${cgCoinUrl(coin.id)}) · 24h volume: ${fmtUSD(md.total_volume?.usd, 0)} · ` +
    `ATH: ${fmtUSD(md.ath?.usd)} · Rank: #${coin.market_cap_rank ?? '—'}\n\n` +
    (mint ? `Solana mint: \`${mint}\` · [GeckoTerminal](https://www.geckoterminal.com/solana/tokens/${mint})\n\n` : '') +
    `## Checks\n${lines}\n\n` +
    `## Notes\n- Every figure above links to its CoinGecko source. "Unknown" means the data needs an Analyst API key — it is not guessed.\n` +
    `- Data: [CoinGecko API](https://www.coingecko.com/en/api) · Generated ${new Date().toISOString().slice(0, 10)} by DD Lens.\n` +
    `- Not financial advice. Do your own research.\n`;
  $('memo').innerHTML = esc(currentMemoMd)
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

/* ---- Main analyse flow -------------------------------------------------- */
async function analyseToken(query) {
  const { coin, mint } = await resolveToken(query);
  const extras = await fetchExtras(coin);
  const onchain = await fetchOnchain(mint);
  const scored = buildChecks(coin, extras.chart, onchain);
  return { coin, mint, extras, onchain, scored };
}

async function analyse(query) {
  const status = $('status');
  status.className = 'status'; status.textContent = 'Fetching live CoinGecko data…';
  $('results').classList.add('hidden');
  try {
    const { coin, mint, extras, onchain, scored } = await analyseToken(query);
    currentCoin = coin; currentMint = mint;
    status.textContent = `Found ${coin.name} (${(coin.symbol || '').toUpperCase()}). Loading chart, comparables and onchain data…`;
    renderResults(coin, mint, extras, onchain, scored);
    status.textContent = '';
  } catch (e) {
    status.className = 'status err';
    status.textContent = e.code === 429
      ? 'CoinGecko rate limit reached (free tier). Wait a minute and try again.'
      : (e.message || 'Analysis failed. Try again.');
  }
}

/* ---- Agent loop: watchlist + trending auto-scan --------------------------
 * This is what makes DD Lens an agent rather than a one-shot form: it keeps
 * watching tokens on its own and flags verdict changes, and it can sweep the
 * trending list without the user typing each ticker. Everything runs in the
 * browser, one token at a time with a pause, to respect the free-tier
 * rate limit (5–15 calls/min). */
const LS_WATCH = 'ddlens_watchlist';
let currentMint = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function loadWatch() { try { return JSON.parse(localStorage.getItem(LS_WATCH) || '[]'); } catch { return []; } }
function saveWatch(list) { try { localStorage.setItem(LS_WATCH, JSON.stringify(list)); } catch { /* ignore */ } }
function verdictWord(v) { return v === 'pass' ? 'PASS' : v === 'caution' ? 'CAUTION' : 'AVOID'; }

function renderWatchlist() {
  const list = loadWatch();
  const el = $('watchlist');
  if (!el) return;
  if (!list.length) { el.innerHTML = '<p class="muted">Watchlist empty. Analyse a token, then add it here — DD Lens re-checks it on its own every 10 minutes and flags any verdict change.</p>'; return; }
  el.innerHTML = `<table><thead><tr><th>Token</th><th>Verdict</th><th>Last checked</th><th></th></tr></thead><tbody>${
    list.map((w, i) => `<tr><td>${esc(w.name)} (${esc(w.symbol)})</td><td>${w.verdict ? `<span class="badge ${w.verdict === 'pass' ? 'good' : w.verdict === 'caution' ? 'warn' : 'bad'}">${verdictWord(w.verdict)}</span>` : '<span class="muted">checking…</span>'}${w.changed ? ' <span class="badge bad">CHANGED</span>' : ''}</td><td>${esc(w.checkedAt || '—')}</td><td><button class="btn" data-watch-open="${i}">Open</button> <button class="btn danger" data-watch-del="${i}">Remove</button></td></tr>`).join('')}</tbody></table>`;
  el.querySelectorAll('[data-watch-open]').forEach((b) => b.addEventListener('click', () => {
    const w = loadWatch()[Number(b.dataset.watchOpen)]; if (w) { $('q').value = w.mint || w.symbol; analyse(w.mint || w.symbol); }
  }));
  el.querySelectorAll('[data-watch-del]').forEach((b) => b.addEventListener('click', () => {
    const list2 = loadWatch(); list2.splice(Number(b.dataset.watchDel), 1); saveWatch(list2); renderWatchlist();
  }));
}

async function recheckWatchlist(quiet) {
  const list = loadWatch();
  if (!list.length) return;
  const st = $('scanStatus'); if (st && !quiet) st.textContent = 'Re-checking watchlist…';
  for (const w of list) {
    try {
      const { scored } = await analyseToken(w.mint || w.symbol);
      w.changed = w.verdict ? scored.verdict !== w.verdict : false;
      w.verdict = scored.verdict;
      w.checkedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    } catch { /* keep the old verdict on failure */ }
    await sleep(2500);
  }
  saveWatch(list); renderWatchlist();
  if (st) st.textContent = list.some((w) => w.changed)
    ? 'Watchlist re-checked — a verdict changed. See the flagged row.'
    : `Watchlist re-checked at ${new Date().toISOString().slice(11, 16)} UTC — no verdict changes.`;
}

async function scanTrending() {
  const st = $('scanStatus'), out = $('scanResults');
  if (!st || !out) return;
  st.textContent = 'Fetching trending tokens…'; out.innerHTML = '';
  let items = [];
  try {
    const t = await cg('/search/trending');
    items = (t.coins || []).slice(0, 7).map((c) => c.item || {});
  } catch { st.textContent = 'Trending unavailable right now.'; return; }
  out.innerHTML = '<table><thead><tr><th>#</th><th>Token</th><th>Verdict</th><th>Flags</th></tr></thead><tbody></tbody></table>';
  const tbody = out.querySelector('tbody');
  let n = 0;
  for (const it of items) {
    n++;
    const row = document.createElement('tr');
    row.innerHTML = `<td>${n}</td><td>${esc(it.name || it.id || '?')}</td><td>…</td><td class="muted">scanning…</td>`;
    tbody.appendChild(row);
    try {
      const { coin, scored } = await analyseToken(it.symbol || it.id);
      const v = scored.verdict;
      row.cells[2].innerHTML = `<span class="badge ${v === 'pass' ? 'good' : v === 'caution' ? 'warn' : 'bad'}">${verdictWord(v)}</span>`;
      row.cells[1].innerHTML = `<a href="${cgCoinUrl(coin.id)}" target="_blank" rel="noopener">${esc(coin.name)} (${esc((coin.symbol || '').toUpperCase())})</a>`;
      row.cells[3].textContent = `${scored.bad} risk · ${scored.warn} watch · ${scored.checks.length} checks`;
    } catch (e) {
      row.cells[2].textContent = '—';
      row.cells[3].textContent = e.code === 429 ? 'Rate-limited — try again in a minute.' : 'Not a Solana token / not found.';
      if (e.code === 429) { st.textContent = 'Rate limit reached — scan stopped. Wait a minute and try again.'; return; }
    }
    await sleep(2500);
  }
  st.textContent = `Scan complete: ${n} trending tokens checked, one at a time. Click a token to open its full memo.`;
}

/* ---- Wallet (Phantom, read-only) ----------------------------------------
 * Phantom's canonical provider is window.phantom.solana (v22+); window.solana
 * is the legacy location, and other Solana wallets inject window.solana too —
 * so detection prefers the Phantom namespace and checks isPhantom. The app
 * never asks for a signature or a transaction: it only reads public balances
 * via the Solana JSON-RPC and prices them with CoinGecko.
 * Handled explicitly: provider absent, non-Phantom wallet, user rejection
 * (code 4001), account switch, wallet-side disconnect, RPC failure (with a
 * fallback endpoint), frozen accounts, native SOL balance, and silent
 * reconnect for already-trusted sites (connect({onlyIfTrusted:true})). */
let walletProvider = null;
let walletPubkey = null;
let walletListenersAttached = false;
const mintPriceCache = new Map();

function getPhantomProvider() {
  const cand = (window.phantom && window.phantom.solana) || window.solana;
  return cand && cand.isPhantom ? cand : null;
}
function hasOtherSolanaWallet() {
  return !!(window.solana || (window.phantom && window.phantom.solana));
}
function shortAddr(pk) { return pk.slice(0, 6) + '…' + pk.slice(-4); }

/* One JSON-RPC call, trying each public endpoint in turn with a timeout.
 * A JSON-RPC error object is a failure, not an empty result — callers must
 * never mistake it for "no accounts". */
async function rpcCall(method, params, timeoutMs = 15000) {
  let lastErr = null;
  for (const url of SOL_RPC_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status} from ${new URL(url).hostname}`);
      const j = await res.json();
      if (j.error) throw new Error(`Solana RPC error: ${j.error.message || ('code ' + j.error.code)}`);
      return j.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Solana RPC unreachable');
}

async function coinByMint(mint) {
  if (mintPriceCache.has(mint)) return mintPriceCache.get(mint);
  const c = await cg(`/coins/solana/contract/${mint}`);
  mintPriceCache.set(mint, c);
  return c;
}

function clearWalletUI(note) {
  walletPubkey = null;
  $('walletAddr').textContent = '';
  $('holdings').innerHTML = note ? `<p class="muted">${esc(note)}</p>` : '';
  const d = $('disconnectWallet'); if (d) d.classList.add('hidden');
}

function attachWalletListeners(provider) {
  if (walletListenersAttached || !provider || typeof provider.on !== 'function') return;
  walletListenersAttached = true;
  provider.on('accountChanged', (pk) => {
    if (!pk) { clearWalletUI('Wallet disconnected.'); return; }
    const next = pk.toString();
    if (next !== walletPubkey) loadHoldings(next);
  });
  provider.on('disconnect', () => clearWalletUI('Wallet disconnected. Connect again to value your holdings.'));
}

async function loadHoldings(pubkey) {
  const out = $('holdings'), addr = $('walletAddr');
  walletPubkey = pubkey;
  addr.textContent = shortAddr(pubkey);
  const d = $('disconnectWallet'); if (d) d.classList.remove('hidden');
  out.innerHTML = '<p class="muted">Reading SOL and SPL token accounts from the public Solana RPC…</p>';
  try {
    const [balRes, ...tokenResults] = await Promise.all([
      rpcCall('getBalance', [pubkey]).catch(() => null),
      ...['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // SPL Token
         'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'  // Token-2022
      ].map((programId) => rpcCall('getTokenAccountsByOwner', [pubkey, { programId }, { encoding: 'jsonParsed' }])),
    ]);
    const accounts = [];
    let frozenSkipped = 0;
    for (const r of tokenResults) {
      for (const a of ((r && r.value) || [])) {
        const info = a.account && a.account.data && a.account.data.parsed && a.account.data.parsed.info;
        if (!info || !info.mint) continue;
        if (info.state && info.state !== 'initialized') { frozenSkipped++; continue; } // frozen: funds locked by issuer
        if (Number(info.tokenAmount && info.tokenAmount.uiAmount) > 0) accounts.push(info);
      }
    }
    // Native SOL balance (not an SPL account, so it is not in the lists above).
    // getBalance returns { context, value: lamports } — the number is inside .value.
    let solAmount = 0, solPrice = null;
    const lamports = balRes && typeof balRes.value === 'number' ? balRes.value : null;
    if (lamports != null) {
      solAmount = lamports / 1e9;
      try { const s = await coinDetail('solana'); solPrice = s.market_data?.current_price?.usd ?? null; } catch { /* price unknown, amount still shown */ }
    }
    const rows = [];
    if (solAmount > 0) rows.push({ name: 'Solana (SOL)', mint: null, amount: solAmount, price: solPrice, coinId: 'solana' });
    for (const a of accounts) {
      let name = a.mint.slice(0, 8) + '…', price = null, coinId = null;
      try {
        const c = await coinByMint(a.mint);
        if (c && c.id) { name = `${c.name} (${(c.symbol || '').toUpperCase()})`; coinId = c.id; price = c.market_data?.current_price?.usd ?? null; }
      } catch { /* keep mint + unknown price */ }
      rows.push({ name, mint: a.mint, amount: Number(a.tokenAmount.uiAmount), price, coinId });
    }
    rows.sort((x, y) => ((y.price || 0) * y.amount) - ((x.price || 0) * x.amount));
    if (!rows.length) { out.innerHTML = '<p class="muted">No SOL or SPL token balances found for this wallet.</p>'; return; }
    const shown = rows.slice(0, 25);
    const total = shown.reduce((s, r) => s + (r.price ? r.price * r.amount : 0), 0);
    out.innerHTML = `<table><thead><tr><th>Token</th><th>Balance</th><th>Price</th><th>Value</th></tr></thead><tbody>${
      shown.map((r) => `<tr><td>${r.coinId ? `<a href="${cgCoinUrl(r.coinId)}" target="_blank" rel="noopener">${esc(r.name)}</a>` : esc(r.name)}</td><td>${fmtNum(r.amount)}</td><td>${fmtUSD(r.price)}</td><td>${r.price ? fmtUSD(r.price * r.amount) : '—'}</td></tr>`).join('')}</tbody></table>
      <p><strong>Valued total: ${fmtUSD(total)}</strong> <span class="muted">(tokens without a CoinGecko price are not counted${rows.length > 25 ? `; showing top 25 of ${rows.length}` : ''})</span></p>
      ${frozenSkipped ? `<p class="muted">${frozenSkipped} frozen account(s) excluded — funds locked by the issuer.</p>` : ''}
      <p class="src">Prices: <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">CoinGecko API</a> · Balances: Solana public RPC · Read-only, no transaction was signed.</p>`;
  } catch (e) {
    out.innerHTML = `<p class="status err">Could not read wallet balances: ${esc(e.message || e)} — the Solana RPC is unavailable right now. Your wallet was not disconnected; try again in a moment.</p>`;
  }
}

async function connectWallet() {
  const out = $('holdings');
  const provider = getPhantomProvider();
  if (!provider) {
    out.innerHTML = hasOtherSolanaWallet()
      ? '<p class="muted">A non-Phantom Solana wallet was detected in this browser. DD Lens only supports Phantom for now — install Phantom to use this feature. The analysis above works without a wallet.</p>'
      : '<p class="muted">Phantom wallet not detected in this browser. Install Phantom to use this feature — the analysis above works without a wallet.</p>';
    return;
  }
  try {
    const res = await provider.connect();
    walletProvider = provider;
    attachWalletListeners(provider);
    await loadHoldings(res.publicKey.toString());
  } catch (e) {
    if (e && e.code === 4001) {
      out.innerHTML = '<p class="muted">You declined the wallet connection. Nothing was connected — the analysis above works without a wallet.</p>';
      return;
    }
    out.innerHTML = `<p class="status err">Wallet connection failed: ${esc(e.message || e)}</p>`;
  }
}

async function disconnectWallet() {
  try { if (walletProvider && walletProvider.disconnect) await walletProvider.disconnect(); } catch { /* ignore */ }
  walletProvider = null;
  clearWalletUI('Wallet disconnected. Connect again to value your holdings.');
}

/* ---- Trending, settings, wiring ----------------------------------------- */
async function loadTrending() {
  try {
    const t = await cg('/search/trending');
    $('trending').innerHTML = (t.coins || []).slice(0, 7).map((c) => {
      const it = c.item || {};
      return `<button data-q="${esc(it.symbol || it.id)}"><img src="${esc(it.thumb || '')}" alt="" onerror="this.style.display='none'">${esc(it.name || it.id)} (${esc((it.symbol || '').toUpperCase())})</button>`;
    }).join('');
    $('trending').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { $('q').value = b.dataset.q; analyse(b.dataset.q); }));
  } catch { $('trending').innerHTML = '<p class="muted">Trending unavailable right now.</p>'; }
}

function refreshKeyPill() {
  const pill = $('keyPill');
  if (getKey()) { pill.textContent = 'Analyst API key set — onchain data on'; pill.classList.add('on'); }
  else { pill.textContent = 'No API key — free data mode'; pill.classList.remove('on'); }
}

$('go').addEventListener('click', () => analyse($('q').value));
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') analyse($('q').value); });
document.querySelectorAll('.examples button').forEach((b) => b.addEventListener('click', () => { $('q').value = b.dataset.q; analyse(b.dataset.q); }));
$('copyMemo').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(currentMemoMd); $('copyMemo').textContent = 'Copied!'; setTimeout(() => { $('copyMemo').textContent = 'Copy memo as Markdown'; }, 2000); }
  catch { $('copyMemo').textContent = 'Copy failed — select the memo text manually'; }
});
$('dlMemo').addEventListener('click', () => {
  const name = (currentCoin ? currentCoin.id : 'memo') + '-dd-memo.md';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([currentMemoMd], { type: 'text/markdown' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
});
$('saveKey').addEventListener('click', () => {
  const v = $('apiKey').value.trim();
  if (!v) { $('keyStatus').textContent = 'Paste a key first.'; return; }
  try { localStorage.setItem(LS_KEY, v); } catch { /* storage unavailable */ }
  $('apiKey').value = ''; refreshKeyPill();
  $('keyStatus').textContent = 'Key saved in this browser only. Re-run an analysis to load onchain data.';
});
$('clearKey').addEventListener('click', () => {
  try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
  refreshKeyPill(); $('keyStatus').textContent = 'Key removed.';
});
$('testKey').addEventListener('click', async () => {
  const k = $('apiKey').value.trim() || getKey();
  if (!k) { $('keyStatus').textContent = 'Paste a key first.'; return; }
  $('keyStatus').textContent = 'Testing key against the Onchain API…';
  try {
    const res = await fetch(`${CG_PRO}/onchain/networks/solana/tokens/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, { headers: { 'x-cg-pro-api-key': k } });
    if (res.ok) { $('keyStatus').textContent = 'Key works — onchain data is available.'; if ($('apiKey').value.trim()) $('saveKey').click(); }
    else $('keyStatus').textContent = `Key test failed (HTTP ${res.status}). Check the key and try again.`;
  } catch (e) { $('keyStatus').textContent = 'Key test failed: ' + e.message; }
});
$('connectWallet').addEventListener('click', connectWallet);
const disconnectBtn = $('disconnectWallet');
if (disconnectBtn) disconnectBtn.addEventListener('click', disconnectWallet);
const scanBtn = $('scanTrending');
if (scanBtn) scanBtn.addEventListener('click', scanTrending);
const addWatchBtn = $('addWatch');
if (addWatchBtn) addWatchBtn.addEventListener('click', () => {
  if (!currentCoin) { $('scanStatus').textContent = 'Analyse a token first, then add it to the watchlist.'; return; }
  const list = loadWatch();
  const id = currentCoin.id;
  if (list.some((w) => w.id === id)) { $('scanStatus').textContent = `${currentCoin.name} is already on the watchlist.`; return; }
  list.push({ id, name: currentCoin.name, symbol: (currentCoin.symbol || '').toUpperCase(), mint: currentMint, verdict: null, changed: false, checkedAt: '' });
  saveWatch(list);
  $('scanStatus').textContent = `${currentCoin.name} added. Re-checking now to record its first verdict…`;
  renderWatchlist();
  recheckWatchlist(true);
});
const recheckBtn = $('recheckWatch');
if (recheckBtn) recheckBtn.addEventListener('click', () => recheckWatchlist(false));
renderWatchlist();
setInterval(() => { if (loadWatch().length) recheckWatchlist(true); }, 10 * 60 * 1000);

refreshKeyPill();
loadTrending();

// Shareable analysis links: ?token=BONK (or ?q=…) runs that analysis on load.
// Never accept an API key via URL — keys stay in local storage only.
const deepToken = new URLSearchParams(location.search).get('token') || new URLSearchParams(location.search).get('q');
if (deepToken) { $('q').value = deepToken; analyse(deepToken); }

// Silent reconnect: if this site was already trusted in Phantom, restore the
// wallet without prompting. Throws (not trusted yet) are ignored on purpose.
(async () => {
  try {
    const p = getPhantomProvider();
    if (!p) return;
    const res = await p.connect({ onlyIfTrusted: true });
    walletProvider = p;
    attachWalletListeners(p);
    await loadHoldings(res.publicKey.toString());
  } catch { /* not trusted yet — the user clicks Connect */ }
})();
