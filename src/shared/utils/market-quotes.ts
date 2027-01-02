import { ref } from 'vue';
import type { Asset, AssetClass, AssetPriceSource } from '@/core/domain/asset.entity';
import {
  usdExchangeRate,
  USD_EXCHANGE_RATE,
  fetchLiveUsdExchangeRate,
} from '@/shared/utils/currency';

export interface AssetPriceMeta {
  priceSource: AssetPriceSource;
  priceSourceProvider?: string;
  priceUpdatedAt?: string;
}

export interface QuoteTarget {
  symbol: string;
  market: 'b3' | 'us' | 'crypto';
  baseTicker: string;
}

export interface ResolvedQuote {
  symbol: string;
  priceInCents: number;
  rawPrice: number;
  currency: string;
  provider: string;
  updatedAt: string;
}

export interface FetchQuotesOptions {
  force?: boolean;
  includeManual?: boolean;
  fetchImpl?: typeof fetch;
}

export interface SyncQuotesResult {
  updatedCount: number;
  failedTickers: string[];
  skippedManualCount: number;
  updatedAssets: Asset[];
}

const ASSET_PRICE_META_STORAGE_KEY = 'trajecta_asset_price_meta_v1';
const QUOTES_CACHE_TTL_MS = 60 * 1000; // 60s

const CRYPTO_ALIASES: Record<string, string> = {
  BITCOIN: 'BTC',
  BTC: 'BTC',
  ETHEREUM: 'ETH',
  ETH: 'ETH',
  SOLANA: 'SOL',
  SOL: 'SOL',
  TETHER: 'USDT',
  USDT: 'USDT',
  USDC: 'USDC',
  BNB: 'BNB',
  CARDANO: 'ADA',
  ADA: 'ADA',
  RIPPLE: 'XRP',
  XRP: 'XRP',
  DOGECOIN: 'DOGE',
  DOGE: 'DOGE',
  POLYGON: 'POL',
  MATIC: 'POL',
  POL: 'POL',
  AVALANCHE: 'AVAX',
  AVAX: 'AVAX',
  CHAINLINK: 'LINK',
  LINK: 'LINK',
  LITECOIN: 'LTC',
  LTC: 'LTC',
};

// Estado reativo global de sincronização de cotações
export const isRefreshingQuotes = ref<boolean>(false);
export const lastQuotesSyncAt = ref<string | null>(null);
export const quotesSyncError = ref<string | null>(null);

const quoteMemoryCache = new Map<string, { quote: ResolvedQuote; fetchedAtMs: number }>();

export function clearMarketQuotesCache(): void {
  quoteMemoryCache.clear();
}

function loadPriceMetaMap(): Record<string, AssetPriceMeta> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(ASSET_PRICE_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePriceMetaMap(map: Record<string, AssetPriceMeta>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ASSET_PRICE_META_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignora erros de quota/privacidade
  }
}

export function saveAssetPriceMeta(assetId: string, meta: AssetPriceMeta): void {
  if (!assetId) return;
  const map = loadPriceMetaMap();
  map[assetId] = {
    priceSource: meta.priceSource,
    priceSourceProvider: meta.priceSourceProvider,
    priceUpdatedAt: meta.priceUpdatedAt,
  };
  writePriceMetaMap(map);
}

export function getAssetPriceMeta(assetId: string): AssetPriceMeta | null {
  if (!assetId) return null;
  const map = loadPriceMetaMap();
  return map[assetId] || null;
}

export function hydrateAssetWithPriceMeta(asset: Asset): Asset {
  if (asset.priceSource) return asset;
  const meta = getAssetPriceMeta(asset.id);
  if (!meta) return asset;
  return {
    ...asset,
    priceSource: meta.priceSource,
    priceSourceProvider: meta.priceSourceProvider,
    priceUpdatedAt: meta.priceUpdatedAt,
  };
}

/**
 * Resolve se um ativo pode ter cotação automática via API e qual símbolo consultar.
 * - `renda_fixa` e `reserva_emergencia` são sempre manuais (retornam null).
 * - `acoes_br` e `fiis`: tickers B3 -> `<TICKER>.SA` (remove sufixo fracionário `F`, ex: PETR4F -> PETR4.SA).
 * - `internacional`: ETFs/BDRs listados na B3 (ex: IVVB11, AAPL34) -> `.SA`; ações/ETFs EUA (ex: AAPL, VOO) -> símbolo puro em USD.
 * - `cripto`: BTC, ETH, SOL, etc. -> `<SYM>-BRL`.
 */
export function resolveAssetQuoteTarget(
  tickerOrName: string,
  assetClass: AssetClass | string
): QuoteTarget | null {
  if (assetClass === 'renda_fixa' || assetClass === 'reserva_emergencia') {
    return null;
  }

  const raw = (tickerOrName || '').trim().toUpperCase();
  if (!raw) return null;

  // Para cripto, aceita ticker ou nome conhecido (ex: "BTC", "Bitcoin", "BTC/BRL", "ETH - Binance")
  if (assetClass === 'cripto') {
    const firstToken = raw.split(/[\s/-]+/)[0] || '';
    const mapped = CRYPTO_ALIASES[firstToken] || CRYPTO_ALIASES[raw];
    if (mapped) {
      return {
        symbol: `${mapped}-BRL`,
        market: 'crypto',
        baseTicker: mapped,
      };
    }
    if (/^[A-Z]{2,6}$/.test(firstToken)) {
      return {
        symbol: `${firstToken}-BRL`,
        market: 'crypto',
        baseTicker: firstToken,
      };
    }
    return null;
  }

  // Ignora descrições longas que claramente não são tickers (ex: "SALDO EM CONTA", "FUNDO MULTIMERCADO XP")
  const firstToken = raw.split(/\s+/)[0] || '';
  if (raw.includes(' ') && !/^[A-Z]{4}\d{1,2}F?$/.test(firstToken)) {
    return null;
  }

  // Já veio com sufixo .SA explícito
  if (/^[A-Z]{4}\d{1,2}\.SA$/.test(firstToken)) {
    const base = firstToken.replace(/\.SA$/, '');
    return { symbol: `${base}.SA`, market: 'b3', baseTicker: base };
  }

  // Padrão B3: 4 letras + 1 ou 2 dígitos (ex: PSSA3, PETR4, HGLG11, IVVB11, AAPL34, TAEE11) + opcional 'F' fracionário
  const b3Match = firstToken.match(/^([A-Z]{4}\d{1,2})F?$/);
  if (b3Match) {
    const base = b3Match[1];
    return {
      symbol: `${base}.SA`,
      market: 'b3',
      baseTicker: base,
    };
  }

  // Internacional (EUA): tickers como AAPL, VOO, VT, QQQ, NVDA, BRK.B
  if (assetClass === 'internacional' && /^[A-Z]{1,5}([.-][A-Z])?$/.test(firstToken)) {
    const normalized = firstToken.replace('.', '-');
    return {
      symbol: normalized,
      market: 'us',
      baseTicker: normalized,
    };
  }

  return null;
}

export function isAssetQuotable(tickerOrName: string, assetClass: AssetClass | string): boolean {
  return resolveAssetQuoteTarget(tickerOrName, assetClass) !== null;
}

function toBrlCents(price: number, currency: string): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (currency.toUpperCase() === 'USD') {
    const rate = usdExchangeRate.value > 0 ? usdExchangeRate.value : USD_EXCHANGE_RATE;
    return Math.round(price * rate * 100);
  }
  return Math.round(price * 100);
}

async function fetchWithTimeout(
  rawFetcher: typeof fetch,
  url: string,
  timeoutMs = 5000,
  isCustomFetch = false
): Promise<Response> {
  if (isCustomFetch || typeof AbortController === 'undefined') {
    return rawFetcher(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await rawFetcher(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchViaBackendProxy(
  symbols: string[],
  rawFetcher: typeof fetch,
  isCustomFetch: boolean
): Promise<Record<string, { price: number; currency: string; provider: string; updatedAt: string }>> {
  const result: Record<string, { price: number; currency: string; provider: string; updatedAt: string }> = {};
  if (symbols.length === 0) return result;

  try {
    const url = `/api/quotes?symbols=${encodeURIComponent(symbols.join(','))}`;
    const res = await fetchWithTimeout(rawFetcher, url, 7000, isCustomFetch);
    if (!res.ok) return result;

    const contentType = res.headers?.get?.('content-type') || '';
    if (contentType && !contentType.includes('application/json')) {
      return result;
    }

    const data = (await res.json()) as {
      quotes?: Record<string, { price?: number; currency?: string; provider?: string; updatedAt?: string }>;
    };

    if (data?.quotes && typeof data.quotes === 'object') {
      for (const [sym, item] of Object.entries(data.quotes)) {
        if (typeof item?.price === 'number' && Number.isFinite(item.price) && item.price > 0) {
          result[sym.toUpperCase()] = {
            price: item.price,
            currency: (item.currency || 'BRL').toUpperCase(),
            provider: item.provider || 'Yahoo Finance',
            updatedAt: item.updatedAt || new Date().toISOString(),
          };
        }
      }
    }
  } catch {
    // Proxy indisponível — prossegue para fallbacks diretos CORS
  }

  return result;
}

async function fetchDirectFallbackForTarget(
  target: QuoteTarget,
  rawFetcher: typeof fetch,
  isCustomFetch: boolean
): Promise<{ price: number; currency: string; provider: string; updatedAt: string } | null> {
  if (target.market === 'crypto') {
    // 1. AwesomeAPI (CORS liberado)
    try {
      const res = await fetchWithTimeout(
        rawFetcher,
        `https://economia.awesomeapi.com.br/json/last/${encodeURIComponent(target.baseTicker)}-BRL`,
        4000,
        isCustomFetch
      );
      if (res.ok) {
        const data = (await res.json()) as Record<string, { bid?: string; ask?: string; create_date?: string }>;
        const entry = data?.[`${target.baseTicker}BRL`];
        const bid = parseFloat(String(entry?.bid ?? '').replace(',', '.'));
        const ask = parseFloat(String(entry?.ask ?? '').replace(',', '.'));
        const price = Number.isFinite(bid) && bid > 0 ? bid : ask;
        if (Number.isFinite(price) && price > 0) {
          return {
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

    // 2. Binance Public API (CORS liberado)
    try {
      const res = await fetchWithTimeout(
        rawFetcher,
        `https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(target.baseTicker)}BRL`,
        4000,
        isCustomFetch
      );
      if (res.ok) {
        const data = (await res.json()) as { price?: string };
        const price = parseFloat(String(data?.price ?? ''));
        if (Number.isFinite(price) && price > 0) {
          return {
            price,
            currency: 'BRL',
            provider: 'Binance',
            updatedAt: new Date().toISOString(),
          };
        }
      }
    } catch {
      // Falha no fallback cripto
    }

    return null;
  }

  if (target.market === 'b3') {
    // Brapi (CORS liberado para tickers públicos)
    try {
      const res = await fetchWithTimeout(
        rawFetcher,
        `https://brapi.dev/api/quote/${encodeURIComponent(target.baseTicker)}`,
        4000,
        isCustomFetch
      );
      if (res.ok) {
        const data = (await res.json()) as {
          results?: Array<{ regularMarketPrice?: number; currency?: string; regularMarketTime?: string }>;
        };
        const item = data?.results?.[0];
        if (typeof item?.regularMarketPrice === 'number' && item.regularMarketPrice > 0) {
          return {
            price: item.regularMarketPrice,
            currency: (item.currency || 'BRL').toUpperCase(),
            provider: 'Brapi (B3)',
            updatedAt: item.regularMarketTime || new Date().toISOString(),
          };
        }
      }
    } catch {
      // Falha no fallback Brapi
    }
  }

  return null;
}

/**
 * Busca cotações em lote para uma lista de ativos.
 * Por padrão respeita `priceSource === 'manual'` (não sobrescreve ativos travados manualmente)
 * e usa cache de 60s (ignorado quando `force: true`).
 */
export async function fetchMarketQuotes(
  assets: Asset[],
  options?: FetchQuotesOptions
): Promise<Map<string, ResolvedQuote>> {
  const result = new Map<string, ResolvedQuote>();
  const rawFetcher = options?.fetchImpl || (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!rawFetcher) return result;

  const isCustomFetch = Boolean(options?.fetchImpl);
  const nowMs = Date.now();

  const targetsByAssetId = new Map<string, QuoteTarget>();
  const symbolsToFetch = new Map<string, QuoteTarget>();

  for (const asset of assets) {
    if (!options?.includeManual && asset.priceSource === 'manual') {
      continue;
    }

    const target = resolveAssetQuoteTarget(asset.tickerOrName, asset.assetClass);
    if (!target) continue;

    targetsByAssetId.set(asset.id, target);

    const cached = quoteMemoryCache.get(target.symbol);
    if (!options?.force && cached && nowMs - cached.fetchedAtMs < QUOTES_CACHE_TTL_MS) {
      result.set(asset.id, cached.quote);
    } else {
      symbolsToFetch.set(target.symbol, target);
    }
  }

  if (symbolsToFetch.size === 0) {
    return result;
  }

  // Se houver algum ativo em USD, garante que o câmbio USD/BRL esteja atualizado
  const hasUsTarget = Array.from(symbolsToFetch.values()).some((t) => t.market === 'us');
  if (hasUsTarget) {
    await fetchLiveUsdExchangeRate({ fetchImpl: options?.fetchImpl });
  }

  const pendingSymbols = Array.from(symbolsToFetch.keys());
  const proxyQuotes = await fetchViaBackendProxy(pendingSymbols, rawFetcher, isCustomFetch);

  const missingTargets: QuoteTarget[] = [];
  for (const [sym, target] of symbolsToFetch.entries()) {
    const raw = proxyQuotes[sym];
    if (raw) {
      const resolved: ResolvedQuote = {
        symbol: sym,
        priceInCents: toBrlCents(raw.price, raw.currency),
        rawPrice: raw.price,
        currency: raw.currency,
        provider: raw.provider,
        updatedAt: raw.updatedAt,
      };
      if (resolved.priceInCents > 0) {
        quoteMemoryCache.set(sym, { quote: resolved, fetchedAtMs: Date.now() });
      }
    } else {
      missingTargets.push(target);
    }
  }

  // Fallback direto CORS apenas para os símbolos que o proxy não retornou
  if (missingTargets.length > 0) {
    await Promise.all(
      missingTargets.map(async (target) => {
        const raw = await fetchDirectFallbackForTarget(target, rawFetcher, isCustomFetch);
        if (raw) {
          const resolved: ResolvedQuote = {
            symbol: target.symbol,
            priceInCents: toBrlCents(raw.price, raw.currency),
            rawPrice: raw.price,
            currency: raw.currency,
            provider: raw.provider,
            updatedAt: raw.updatedAt,
          };
          if (resolved.priceInCents > 0) {
            quoteMemoryCache.set(target.symbol, { quote: resolved, fetchedAtMs: Date.now() });
          }
        }
      })
    );
  }

  for (const [assetId, target] of targetsByAssetId.entries()) {
    const cached = quoteMemoryCache.get(target.symbol);
    if (cached && cached.quote.priceInCents > 0) {
      result.set(assetId, cached.quote);
    }
  }

  return result;
}

/**
 * Busca a cotação atual em tempo real para um único ativo (usado no modal Editar/Adicionar Ativo).
 */
export async function fetchSingleAssetQuote(
  tickerOrName: string,
  assetClass: AssetClass | string,
  options?: { force?: boolean; fetchImpl?: typeof fetch }
): Promise<ResolvedQuote | null> {
  const target = resolveAssetQuoteTarget(tickerOrName, assetClass);
  if (!target) return null;

  const syntheticAsset: Asset = {
    id: '__single_lookup__',
    tickerOrName,
    assetClass: assetClass as AssetClass,
    institution: '',
    totalQuantity: 1,
    averagePriceInCents: 0,
    currentPriceInCents: 0,
    targetPercent: 0,
    createdAt: '',
    updatedAt: '',
  };

  const quotes = await fetchMarketQuotes([syntheticAsset], {
    force: options?.force ?? true,
    includeManual: true,
    fetchImpl: options?.fetchImpl,
  });

  return quotes.get('__single_lookup__') || null;
}

/**
 * Atualiza as cotações de mercado dos ativos elegíveis no IndexedDB (Dexie),
 * persiste os metadados de origem ('api' vs 'manual') e sincroniza o preço com o Supabase.
 */
export async function syncPortfolioMarketQuotes(
  assets: Asset[],
  deps: {
    updateLocalAsset: (id: string, changes: Partial<Asset>) => Promise<unknown>;
    upsertCloudAsset: (asset: Asset) => Promise<void>;
  },
  options?: FetchQuotesOptions
): Promise<SyncQuotesResult> {
  isRefreshingQuotes.value = true;
  quotesSyncError.value = null;

  try {
    const skippedManualCount = assets.filter(
      (a) => !options?.includeManual && a.priceSource === 'manual' && isAssetQuotable(a.tickerOrName, a.assetClass)
    ).length;

    const quotesMap = await fetchMarketQuotes(assets, options);
    const updatedAssets: Asset[] = [];
    const failedTickers: string[] = [];

    for (const asset of assets) {
      if (!options?.includeManual && asset.priceSource === 'manual') continue;
      if (!isAssetQuotable(asset.tickerOrName, asset.assetClass)) continue;

      const quote = quotesMap.get(asset.id);
      if (!quote || quote.priceInCents <= 0) {
        failedTickers.push(asset.tickerOrName);
        continue;
      }

      const now = new Date().toISOString();
      const updatedAsset: Asset = {
        ...asset,
        currentPriceInCents: quote.priceInCents,
        priceSource: 'api',
        priceSourceProvider: quote.provider,
        priceUpdatedAt: quote.updatedAt || now,
        updatedAt: now,
      };

      await deps.updateLocalAsset(asset.id, {
        currentPriceInCents: updatedAsset.currentPriceInCents,
        priceSource: updatedAsset.priceSource,
        priceSourceProvider: updatedAsset.priceSourceProvider,
        priceUpdatedAt: updatedAsset.priceUpdatedAt,
        updatedAt: now,
      });

      saveAssetPriceMeta(asset.id, {
        priceSource: 'api',
        priceSourceProvider: quote.provider,
        priceUpdatedAt: updatedAsset.priceUpdatedAt,
      });

      // Só dispara upsert na nuvem se o valor realmente mudou (evita writes desnecessários)
      if (asset.currentPriceInCents !== updatedAsset.currentPriceInCents) {
        void deps.upsertCloudAsset(updatedAsset);
      }

      updatedAssets.push(updatedAsset);
    }

    lastQuotesSyncAt.value = new Date().toISOString();

    return {
      updatedCount: updatedAssets.length,
      failedTickers,
      skippedManualCount,
      updatedAssets,
    };
  } catch (err) {
    quotesSyncError.value = err instanceof Error ? err.message : 'Erro ao atualizar cotações.';
    return {
      updatedCount: 0,
      failedTickers: [],
      skippedManualCount: 0,
      updatedAssets: [],
    };
  } finally {
    isRefreshingQuotes.value = false;
  }
}

/**
 * Formata timestamp ISO de última atualização de cotação para exibição compacta em PT-BR
 */
export function formatQuoteUpdatedTime(iso?: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 60) return 'agora';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `há ${diffHours}h`;
  return dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}
