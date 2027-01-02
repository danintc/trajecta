import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db, clearTestDatabase } from '@/adapters/out/storage/dexie-db';
import { cloudSyncService } from '@/adapters/out/storage/cloud-sync.service';
import { supabase } from '@/adapters/out/supabase/supabase-client';

describe('cloudSyncService (Dexie <-> Supabase Integration)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await clearTestDatabase();
  });

  it('deve retornar false em pullFromCloudToLocal quando não houver sessão autenticada', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValueOnce({
      data: { session: null },
      error: null,
    });

    const synced = await cloudSyncService.pullFromCloudToLocal();
    expect(synced).toBe(false);
  });

  it('deve hidratar o Dexie local com dados da nuvem e converter transicao_empresa para mudanca_empresa', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-123' } } as any },
      error: null,
    });

    const mockFrom = vi.fn((table: string) => {
      if (table === 'transactions') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'cloud-tx-1',
                  user_id: 'user-123',
                  type: 'income',
                  description: 'Salário Cloud',
                  amount_in_cents: 950000,
                  date: '2026-10-05',
                  category_id: 'cat-salario',
                  account_or_card: 'Itaú',
                  is_installment: false,
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === 'assets') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'cloud-asset-1',
                  user_id: 'user-123',
                  ticker_or_name: 'WEGE3',
                  asset_class: 'acoes_br',
                  institution: 'BTG Pactual',
                  total_quantity: 50,
                  average_price_in_cents: 4000,
                  current_price_in_cents: 4500,
                  target_percent: 30,
                },
              ],
              error: null,
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: async () => ({
            data: [
              {
                id: 'cloud-career-1',
                user_id: 'user-123',
                company: 'GlobalTech',
                role: 'Staff Engineer',
                start_date: '2026-01',
                gross_salary_in_cents: 1800000,
                net_salary_in_cents: 1350000,
                change_reason: 'transicao_empresa',
                meal_allowance_in_cents: 150000,
                annual_bonus_estimated_in_cents: 3000000,
              },
            ],
            error: null,
          }),
        }),
      };
    });

    vi.spyOn(supabase, 'from').mockImplementation(mockFrom as any);

    const synced = await cloudSyncService.pullFromCloudToLocal();
    expect(synced).toBe(true);

    const localTxs = await db.transactions.toArray();
    const localAssets = await db.assets.toArray();
    const localCareers = await db.careerRecords.toArray();

    expect(localTxs).toHaveLength(1);
    expect(localTxs[0].amountInCents).toBe(950000);

    expect(localAssets).toHaveLength(1);
    expect(localAssets[0].tickerOrName).toBe('WEGE3');

    expect(localCareers).toHaveLength(1);
    expect(localCareers[0].changeReason).toBe('mudanca_empresa');
  });

  it('deve enviar dados locais para a nuvem (pushAllLocalToCloud) mapeando mudanca_empresa para transicao_empresa', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-123' } } as any },
      error: null,
    });

    await db.careerRecords.add({
      id: 'local-career-1',
      company: 'NovaCorp',
      role: 'Tech Lead',
      startDate: '2026-06',
      grossSalaryInCents: 1500000,
      netSalaryInCents: 1100000,
      changeReason: 'mudanca_empresa',
      mealAllowanceInCents: 120000,
      annualBonusEstimatedInCents: 2000000,
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    });

    const upsertedRows: Record<string, any[]> = {};

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => ({
      delete: () => ({
        eq: async () => ({ error: null }),
      }),
      upsert: async (rows: any) => {
        upsertedRows[table] = Array.isArray(rows) ? rows : [rows];
        return { error: null };
      },
    })) as any);

    await cloudSyncService.pushAllLocalToCloud();

    expect(upsertedRows['career_records']).toHaveLength(1);
    expect(upsertedRows['career_records'][0].change_reason).toBe('transicao_empresa');
    expect(upsertedRows['career_records'][0].user_id).toBe('user-123');
  });

  it('deve preservar edição local mais recente de ativo durante pullFromCloudToLocal e reenviar para a nuvem', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-123' } } as any },
      error: null,
    });

    await db.assets.add({
      id: 'asset-manual-1',
      tickerOrName: 'Reserva em Dólar',
      assetClass: 'renda_fixa',
      institution: 'XP Investimentos',
      totalQuantity: 1,
      averagePriceInCents: 1000000,
      currentPriceInCents: 2250000,
      priceSource: 'manual',
      targetPercent: 30,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2027-01-02T05:30:00.000Z',
    });

    const upsertedAssets: any[] = [];
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'assets') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'asset-manual-1',
                  user_id: 'user-123',
                  ticker_or_name: 'Reserva em Dólar',
                  asset_class: 'renda_fixa',
                  institution: 'XP Investimentos',
                  total_quantity: 1,
                  average_price_in_cents: 878078,
                  current_price_in_cents: 1482039,
                  target_percent: 30,
                  created_at: '2026-01-01T00:00:00.000Z',
                  updated_at: '2026-10-21T00:00:00.000Z',
                },
              ],
              error: null,
            }),
          }),
          upsert: async (row: any) => {
            upsertedAssets.push(row);
            return { error: null };
          },
        };
      }
      return {
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      };
    }) as any);

    const synced = await cloudSyncService.pullFromCloudToLocal();
    expect(synced).toBe(true);

    const saved = await db.assets.get('asset-manual-1');
    expect(saved?.currentPriceInCents).toBe(2250000);
    expect(saved?.priceSource).toBe('manual');
    expect(upsertedAssets).toHaveLength(1);
    expect(upsertedAssets[0].current_price_in_cents).toBe(2250000);
  });

  it('deve preservar priceSource manual do Dexie mesmo se o localStorage tiver sido limpo', async () => {
    localStorage.clear();
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-123' } } as any },
      error: null,
    });

    await db.assets.add({
      id: 'asset-usdc',
      tickerOrName: 'USDC',
      assetClass: 'cripto',
      institution: 'XP Investimentos',
      totalQuantity: 1,
      averagePriceInCents: 64497,
      currentPriceInCents: 64497,
      priceSource: 'manual',
      targetPercent: 10,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-10-21T00:00:00.000Z',
    });

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'assets') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'asset-usdc',
                  user_id: 'user-123',
                  ticker_or_name: 'USDC',
                  asset_class: 'cripto',
                  institution: 'XP Investimentos',
                  total_quantity: 1,
                  average_price_in_cents: 64497,
                  current_price_in_cents: 64497,
                  target_percent: 10,
                  created_at: '2026-01-01T00:00:00.000Z',
                  updated_at: '2027-01-02T00:00:00.000Z',
                },
              ],
              error: null,
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      };
    }) as any);

    await cloudSyncService.pullFromCloudToLocal();

    const saved = await db.assets.get('asset-usdc');
    expect(saved?.priceSource).toBe('manual');
    expect(saved?.currentPriceInCents).toBe(64497);
  });
});
