import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import AddAssetModal from '@/adapters/in/ui/components/AddAssetModal.vue';
import AddCareerModal from '@/adapters/in/ui/components/AddCareerModal.vue';
import { db, clearTestDatabase } from '@/adapters/out/storage/dexie-db';
import { cloudSyncService } from '@/adapters/out/storage/cloud-sync.service';

describe('Modals Persistence Integration (AddAssetModal & AddCareerModal -> Dexie + CloudSync)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await clearTestDatabase();
    vi.spyOn(cloudSyncService, 'upsertAsset').mockResolvedValue();
    vi.spyOn(cloudSyncService, 'upsertCareerRecord').mockResolvedValue();
  });

  it('deve cadastrar novo ativo via AddAssetModal e recalcular preço médio ponderado ao adicionar o mesmo ticker', async () => {
    const wrapper = mount(AddAssetModal, {
      props: { isOpen: true },
      global: {
        stubs: { Teleport: true },
      },
    });

    // 1ª Compra: 100 cotas de PETR4 a R$ 30,00 (3000 centavos)
    await wrapper.find('[data-testid="input-asset-ticker"]').setValue('petr4');
    await wrapper.find('[data-testid="input-asset-qty"]').setValue('100');
    await wrapper.find('[data-testid="input-asset-price"]').setValue('30,00');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    let saved = await db.assets.where('tickerOrName').equals('PETR4').first();
    expect(saved).toBeDefined();
    expect(saved?.totalQuantity).toBe(100);
    expect(saved?.averagePriceInCents).toBe(3000);
    expect(cloudSyncService.upsertAsset).toHaveBeenCalledTimes(1);

    // 2ª Compra do mesmo ativo: +100 cotas de PETR4 a R$ 40,00 (4000 centavos) -> PM esperado: R$ 35,00 (3500 centavos)
    await wrapper.find('[data-testid="input-asset-ticker"]').setValue('PETR4');
    await wrapper.find('[data-testid="input-asset-qty"]').setValue('100');
    await wrapper.find('[data-testid="input-asset-price"]').setValue('40,00');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    const allAssets = await db.assets.toArray();
    expect(allAssets).toHaveLength(1);
    saved = allAssets[0];
    expect(saved.totalQuantity).toBe(200);
    expect(saved.averagePriceInCents).toBe(3500);
    expect(saved.currentPriceInCents).toBe(4000);
    expect(saved.priceSource).toBe('manual');
    expect(cloudSyncService.upsertAsset).toHaveBeenCalledTimes(2);
  });

  it('deve persistir novo marco de carreira via AddCareerModal no Dexie e acionar sincronização na nuvem', async () => {
    const wrapper = mount(AddCareerModal, {
      props: { isOpen: true },
      global: {
        stubs: { Teleport: true },
      },
    });

    await wrapper.find('[data-testid="input-career-company"]').setValue('Nubank');
    await wrapper.find('[data-testid="input-career-role"]').setValue('Staff Software Engineer');
    await wrapper.find('[data-testid="input-career-gross"]').setValue('20.000,00');
    await wrapper.find('[data-testid="input-career-net"]').setValue('15.200,00');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    const records = await db.careerRecords.toArray();
    expect(records).toHaveLength(1);
    expect(records[0].company).toBe('Nubank');
    expect(records[0].role).toBe('Staff Software Engineer');
    expect(records[0].grossSalaryInCents).toBe(2000000);
    expect(records[0].netSalaryInCents).toBe(1520000);
    expect(cloudSyncService.upsertCareerRecord).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('success')).toBeTruthy();
  });

  it('deve sugerir automaticamente a última empresa preenchida ao editar um card com empresa genérica e permitir escolher outra', async () => {
    window.localStorage.setItem('trajecta_recent_career_companies', JSON.stringify(['Nubank', 'Itaú']));

    const genericRecord = {
      id: 'career-gen-1',
      company: 'Tech & QA Engineering',
      role: 'Mid level QA Analyst',
      startDate: '2026-10',
      grossSalaryInCents: 750000,
      netSalaryInCents: 712397,
      mealAllowanceInCents: 0,
      annualBonusEstimatedInCents: 0,
      changeReason: 'promocao' as const,
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    };

    const wrapper = mount(AddCareerModal, {
      props: {
        isOpen: true,
        recordToEdit: genericRecord,
      },
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    // Deve já vir preenchido com "Nubank" (última empresa preenchida) em vez de "Tech & QA Engineering"
    const companyInput = wrapper.find('[data-testid="input-career-company"]');
    expect((companyInput.element as HTMLInputElement).value).toBe('Nubank');
    expect(wrapper.find('[data-testid="badge-company-autosuggested"]').exists()).toBe(true);

    // Clicar na segunda sugestão ("Itaú") troca em 1 clique
    await wrapper.find('[data-testid="btn-suggest-company-1"]').trigger('click');
    expect((companyInput.element as HTMLInputElement).value).toBe('Itaú');

    // Clicar em "+ Escolher outra" limpa o campo para digitar uma nova empresa
    await wrapper.find('[data-testid="btn-career-company-other"]').trigger('click');
    expect((companyInput.element as HTMLInputElement).value).toBe('');
  });

  it('deve exibir status Automático (API) vs Manual na cotação atual do AddAssetModal, alternar para Manual ao editar e permitir buscar cotação via API', async () => {
    const asset = {
      id: 'asset-pssa3',
      tickerOrName: 'PSSA3',
      assetClass: 'acoes_br' as const,
      institution: 'XP Investimentos',
      totalQuantity: 100,
      averagePriceInCents: 2208,
      currentPriceInCents: 4475,
      priceSource: 'api' as const,
      priceSourceProvider: 'Yahoo Finance',
      priceUpdatedAt: '2027-01-02T02:00:00.000Z',
      targetPercent: 20,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    await db.assets.add(asset);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          quotes: {
            'PSSA3.SA': {
              symbol: 'PSSA3.SA',
              price: 52.4,
              currency: 'BRL',
              provider: 'Yahoo Finance',
              updatedAt: '2027-01-02T02:05:00.000Z',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const wrapper = mount(AddAssetModal, {
      props: { isOpen: true, assetToEdit: asset },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    // Inicia mostrando Automático (API • Yahoo Finance)
    expect(wrapper.find('[data-testid="badge-price-source"]').text()).toContain('Automático (API');
    expect(wrapper.find('[data-testid="badge-price-source"]').text()).toContain('Yahoo Finance');

    // Ao digitar manualmente na cotação, muda imediatamente para Manual
    await wrapper.find('[data-testid="input-asset-current-price"]').setValue('48,00');
    expect(wrapper.find('[data-testid="badge-price-source"]').text()).toContain('Manual');

    // Ao clicar em "Usar API", busca cotação real (52,40) e volta para Automático (API)
    await wrapper.find('[data-testid="btn-fetch-asset-quote"]').trigger('click');
    await flushPromises();

    expect(fetchSpy).toHaveBeenCalled();
    expect(
      (wrapper.find('[data-testid="input-asset-current-price"]').element as HTMLInputElement).value
    ).toBe('52,40');
    expect(wrapper.find('[data-testid="badge-price-source"]').text()).toContain('Automático (API');

    // Ao salvar, persiste o novo preço e a origem 'api'
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    const saved = await db.assets.get('asset-pssa3');
    expect(saved?.currentPriceInCents).toBe(5240);
    expect(saved?.priceSource).toBe('api');
    expect(saved?.priceSourceProvider).toBe('Yahoo Finance');
  });
});
