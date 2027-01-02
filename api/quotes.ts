/**
 * Vercel Serverless Function: /api/quotes
 * Busca cotações reais de ações B3 (.SA), FIIs (.SA), ETFs/BDRs, ações EUA e criptoativos (-BRL)
 * sem bloqueio de CORS no navegador.
 *
 * Exemplo: GET /api/quotes?symbols=PSSA3.SA,IVVB11.SA,AAPL,BTC-BRL
 */

interface QuoteItem {
  symbol: string;
  price: number;
  currency: string;
  provider: string;
  updatedAt: string;
}

interface VercelRequestLike {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
}

interface VercelResponseLike {
  setHeader(name: string, value: string): void;
  status(code: number): VercelResponseLike;
  json(body: unknown): void;
  end(): void;
}

const YAHOO_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromYahoo(symbol: string): Promise<QuoteItem | null> {
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

  for (const host of hosts) {
    try {
      const url = `${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
      const res = await fetchWithTimeout(url, { headers: YAHOO_HEADERS });
      if (!res.ok) continue;

      const data = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: {
              regularMarketPrice?: number;
              previousClose?: number;
              chartPreviousClose?: number;
              currency?: string;
              regularMarketTime?: number;
            };
          }>;
        };
      };

      const meta = data?.chart?.result?.[0]?.meta;
      const price =
        typeof meta?.regularMarketPrice === 'number' && meta.regularMarketPrice > 0
          ? meta.regularMarketPrice
          : typeof meta?.previousClose === 'number' && meta.previousClose > 0
            ? meta.previousClose
            : typeof meta?.chartPreviousClose === 'number' && meta.chartPreviousClose > 0
              ? meta.chartPreviousClose
              : null;

      if (price !== null && Number.isFinite(price)) {
        const updatedAt =
          typeof meta?.regularMarketTime === 'number'
            ? new Date(meta.regularMarketTime * 1000).toISOString()
            : new Date().toISOString();

        return {
          symbol,
          price,
          currency: (meta?.currency || (symbol.endsWith('.SA') || symbol.endsWith('-BRL') ? 'BRL' : 'USD')).toUpperCase(),
          provider: 'Yahoo Finance',
          updatedAt,
        };
      }
    } catch {
      // Tenta próximo host Yahoo
    }
  }

  return null;
}

async function fetchFromBrapi(symbol: string): Promise<QuoteItem | null> {
  const cleanTicker = symbol.replace(/\.SA$/i, '');
  try {
    const token = process.env.BRAPI_TOKEN;
    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : '';
    const url = `https://brapi.dev/api/quote/${encodeURIComponent(cleanTicker)}${tokenQuery}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      results?: Array<{
        regularMarketPrice?: number;
        currency?: string;
        regularMarketTime?: string;
      }>;
    };

    const item = data?.results?.[0];
    if (typeof item?.regularMarketPrice === 'number' && item.regularMarketPrice > 0) {
      return {
        symbol,
        price: item.regularMarketPrice,
        currency: (item.currency || 'BRL').toUpperCase(),
        provider: 'Brapi (B3)',
        updatedAt: item.regularMarketTime || new Date().toISOString(),
      };
    }
  } catch {
    // Ignora falha do fallback Brapi
  }
  return null;
}

async function fetchCryptoQuote(symbol: string): Promise<QuoteItem | null> {
  const base = symbol.replace(/-BRL$/i, '').toUpperCase();

  // 1. AwesomeAPI (Cripto em BRL)
  try {
    const res = await fetchWithTimeout(`https://economia.awesomeapi.com.br/json/last/${encodeURIComponent(base)}-BRL`);
    if (res.ok) {
      const data = (await res.json()) as Record<string, { bid?: string; ask?: string; create_date?: string }>;
      const entry = data?.[`${base}BRL`];
      const bid = parseFloat(String(entry?.bid ?? '').replace(',', '.'));
      const ask = parseFloat(String(entry?.ask ?? '').replace(',', '.'));
      const price = Number.isFinite(bid) && bid > 0 ? bid : ask;
      if (Number.isFinite(price) && price > 0) {
        return {
          symbol,
          price,
          currency: 'BRL',
          provider: 'AwesomeAPI',
          updatedAt: entry?.create_date || new Date().toISOString(),
        };
      }
    }
  } catch {
    // Prossegue para Binance
  }

  // 2. Binance Public API (par BRL)
  try {
    const res = await fetchWithTimeout(`https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(base)}BRL`);
    if (res.ok) {
      const data = (await res.json()) as { price?: string };
      const price = parseFloat(String(data?.price ?? ''));
      if (Number.isFinite(price) && price > 0) {
        return {
          symbol,
          price,
          currency: 'BRL',
          provider: 'Binance',
          updatedAt: new Date().toISOString(),
        };
      }
    }
  } catch {
    // Prossegue para Yahoo Finance
  }

  return fetchFromYahoo(symbol);
}

async function resolveQuote(symbol: string): Promise<QuoteItem | null> {
  if (symbol.endsWith('-BRL')) {
    return fetchCryptoQuote(symbol);
  }

  const yahoo = await fetchFromYahoo(symbol);
  if (yahoo) return yahoo;

  if (symbol.endsWith('.SA')) {
    return fetchFromBrapi(symbol);
  }

  return null;
}

export default async function handler(req: VercelRequestLike, res: VercelResponseLike): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const rawSymbols = req.query?.symbols;
  const joined = Array.isArray(rawSymbols) ? rawSymbols.join(',') : String(rawSymbols || '');
  const symbols = Array.from(
    new Set(
      joined
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9.-]{1,18}$/.test(s))
    )
  ).slice(0, 40);

  if (symbols.length === 0) {
    res.status(400).json({ error: 'Informe ao menos um símbolo válido em ?symbols=' });
    return;
  }

  const settled = await Promise.all(
    symbols.map(async (sym) => ({ sym, quote: await resolveQuote(sym) }))
  );

  const quotes: Record<string, QuoteItem> = {};
  const failed: string[] = [];

  for (const { sym, quote } of settled) {
    if (quote) {
      quotes[sym] = quote;
    } else {
      failed.push(sym);
    }
  }

  res.status(200).json({
    quotes,
    failed,
    fetchedAt: new Date().toISOString(),
  });
}
