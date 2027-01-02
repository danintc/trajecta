import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  resolveAssetQuoteTarget,
  isAssetQuotable,
  fetchMarketQuotes,
  fetchSingleAssetQuote,
  syncPortfolioMarketQuotes,
  clearMarketQuotesCache,
  saveAssetPriceMeta,
  hydrateAssetWithPriceMeta,
} from '@/shared/utils/market-quotes';
import { setUsdExchangeRate } from '@/shared/utils/currency';
import type { Asset } from '@/core/domain/asset.entity';

function makeAsset(overrides: Partial<Asset>): Asset {
  return {
    id: 'asset-1',
    tickerOrName: 'PSSA3',
    assetClass: 'acoes_br',
    institution: 'XP Investimentos',
    totalQuantity: 100,
    averagePriceInCents: 2208,
    currentPriceInCents: 4475,
    targetPercent: 20,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('market-quotes service', () => {
  beforeEach(() => {
    clearMarketQuotesCache();
    localStorage.clear();
    setUsdExchangeRate(5.5, 'Teste');
  });

  it('resolve corretamente tickers B3 (ações, fracionário, FIIs, ETFs/BDRs), EUA e cripto, ignorando renda fixa e caixa', () => {
    expect(resolveAssetQuoteTarget('PSSA3', 'acoes_br')).toEqual({
      symbol: 'PSSA3.SA',
      market: 'b3',
      baseTicker: 'PSSA3',
    });
    expect(resolveAssetQuoteTarget('petr4f', 'acoes_br')).toEqual({
      symbol: 'PETR4.SA',
      market: 'b3',
      baseTicker: 'PETR4',
    });
    expect(resolveAssetQuoteTarget('HGLG11', 'fiis')).toEqual({
      symbol: 'HGLG11.SA',
      market: 'b3',
      baseTicker: 'HGLG11',
    });
    expect(resolveAssetQuoteTarget('IVVB11', 'internacional')).toEqual({
      symbol: 'IVVB11.SA',
      market: 'b3',
      baseTicker: 'IVVB11',
    });
    expect(resolveAssetQuoteTarget('AAPL', 'internacional')).toEqual({
      symbol: 'AAPL',
      market: 'us',
      baseTicker: 'AAPL',
    });
    expect(resolveAssetQuoteTarget('Bitcoin', 'cripto')).toEqual({
      symbol: 'BTC-BRL',
      market: 'crypto',
      baseTicker: 'BTC',
    });
    expect(resolveAssetQuoteTarget('Tesouro IPCA+ 2035', 'renda_fixa')).toBeNull();
    expect(resolveAssetQuoteTarget('Saldo XP', 'reserva_emergencia')).toBeNull();
    expect(isAssetQuotable('Saldo em Conta', 'acoes_br')).toBe(false);
  });

  it('busca cotações reais via /api/quotes, converte USD para BRL e respeita ativos travados como manual', async () => {
    const assets: Asset[] = [
      makeAsset({ id: 'a-pssa', tickerOrName: 'PSSA3', assetClass: 'acoes_br' }),
      makeAsset({
        id: 'a-manual',
        tickerOrName: 'VALE3',
        assetClass: 'acoes_br',
        priceSource: 'manual',
        currentPriceInCents: 6000,
      }),
      makeAsset({ id: 'a-aapl', tickerOrName: 'AAPL', assetClass: 'internacional' }),
      makeAsset({ id: 'a-rf', tickerOrName: 'CDB 110% CDI', assetClass: 'renda_fixa' }),
    ];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/quotes')) {
        return new Response(
          JSON.stringify({
            quotes: {
              'PSSA3.SA': {
                symbol: 'PSSA3.SA',
                price: 51.25,
                currency: 'BRL',
                provider: 'Yahoo Finance',
                updatedAt: '2027-01-02T02:00:00.000Z',
              },
              AAPL: {
                symbol: 'AAPL',
                price: 200.0,
                currency: 'USD',
                provider: 'Yahoo Finance',
                updatedAt: '2027-01-02T02:00:00.000Z',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('awesomeapi.com.br/json/last/USD-BRL')) {
        return new Response(JSON.stringify({ USDBRL: { bid: '5.50' } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const quotes = await fetchMarketQuotes(assets, { force: true, fetchImpl: mockFetch });

    expect(quotes.get('a-pssa')?.priceInCents).toBe(5125);
    expect(quotes.get('a-pssa')?.provider).toBe('Yahoo Finance');
    // AAPL: $200 * 5.50 = R$ 1100.00 = 110000 centavos
    expect(quotes.get('a-aapl')?.priceInCents).toBe(110000);
    // Ativo manual e renda fixa não devem ser consultados
    expect(quotes.has('a-manual')).toBe(false);
    expect(quotes.has('a-rf')).toBe(false);
  });

  it('usa fallback direto CORS (Brapi para B3 e AwesomeAPI para cripto) quando /api/quotes não está disponível', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/quotes')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('brapi.dev/api/quote/PETR4')) {
        return new Response(
          JSON.stringify({
            results: [{ regularMarketPrice: 39.8, currency: 'BRL' }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('awesomeapi.com.br/json/last/BTC-BRL')) {
        return new Response(
          JSON.stringify({
            BTCBRL: { bid: '520000.00' },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const petr = await fetchSingleAssetQuote('PETR4', 'acoes_br', { fetchImpl: mockFetch });
    expect(petr?.priceInCents).toBe(3980);
    expect(petr?.provider).toBe('Brapi (B3)');

    const btc = await fetchSingleAssetQuote('BTC', 'cripto', { fetchImpl: mockFetch });
    expect(btc?.priceInCents).toBe(52000000);
    expect(btc?.provider).toBe('AwesomeAPI');
  });

  it('atualiza ativos via syncPortfolioMarketQuotes, persiste metadados API e hidrata corretamente após pull', async () => {
    const pssa = makeAsset({ id: 'asset-pssa', tickerOrName: 'PSSA3', currentPriceInCents: 4475 });
    const manualAsset = makeAsset({
      id: 'asset-manual',
      tickerOrName: 'ITUB4',
      currentPriceInCents: 3500,
      priceSource: 'manual',
    });

    const updateLocalAsset = vi.fn().mockResolvedValue(1);
    const upsertCloudAsset = vi.fn().mockResolvedValue(undefined);

    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          quotes: {
            'PSSA3.SA': {
              symbol: 'PSSA3.SA',
              price: 49.9,
              currency: 'BRL',
              provider: 'Yahoo Finance',
              updatedAt: '2027-01-02T02:00:00.000Z',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const summary = await syncPortfolioMarketQuotes(
      [pssa, manualAsset],
      { updateLocalAsset, upsertCloudAsset },
      { force: true, fetchImpl: mockFetch }
    );

    expect(summary.updatedCount).toBe(1);
    expect(summary.skippedManualCount).toBe(1);
    expect(updateLocalAsset).toHaveBeenCalledWith(
      'asset-pssa',
      expect.objectContaining({
        currentPriceInCents: 4990,
        priceSource: 'api',
        priceSourceProvider: 'Yahoo Finance',
      })
    );
    expect(upsertCloudAsset).toHaveBeenCalledTimes(1);

    // Simula um row vindo do Supabase sem priceSource -> hidratação local restaura 'api'
    const fromCloud = makeAsset({ id: 'asset-pssa', currentPriceInCents: 4990, priceSource: undefined });
    const hydrated = hydrateAssetWithPriceMeta(fromCloud);
    expect(hydrated.priceSource).toBe('api');
    expect(hydrated.priceSourceProvider).toBe('Yahoo Finance');

    // Testa persistência explícita de 'manual'
    saveAssetPriceMeta('asset-manual', { priceSource: 'manual' });
    const hydratedManual = hydrateAssetWithPriceMeta(
      makeAsset({ id: 'asset-manual', priceSource: undefined })
    );
    expect(hydratedManual.priceSource).toBe('manual');
  });
});
