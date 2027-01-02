import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import InvestmentsScreen from '@/adapters/in/ui/screens/InvestmentsScreen.vue';
import { Asset } from '@/core/domain/asset.entity';

describe('InvestmentsScreen Component', () => {
  const mockAssets: Asset[] = [
    {
      id: 'asset-1',
      tickerOrName: 'TESOURO IPCA+ 2035',
      assetClass: 'renda_fixa',
      institution: 'BTG Pactual',
      totalQuantity: 10,
      averagePriceInCents: 300000,
      currentPriceInCents: 320000,
      targetPercent: 50,
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
    },
    {
      id: 'asset-2',
      tickerOrName: 'HGLG11',
      assetClass: 'fiis',
      institution: 'XP Investimentos',
      totalQuantity: 100,
      averagePriceInCents: 15000,
      currentPriceInCents: 16000,
      targetPercent: 50,
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
    },
  ];

  it('deve exibir EmptyState quando não houver ativos cadastrados', () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    expect(wrapper.find('[data-testid="screen-invest"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Nenhum ativo na carteira');
  });

  it('deve renderizar KPIs, custódia por corretora, simulador de rebalanceamento e filtrar por classe no container unificado', async () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: mockAssets,
        isPrivacyActive: false,
      },
    });

    expect(wrapper.text()).toContain('BTG Pactual');
    expect(wrapper.text()).toContain('XP Investimentos');
    expect(wrapper.text()).toContain('Simulador de Aporte Inteligente');
    expect(wrapper.text()).not.toContain('Simular Fases');

    // Expandir categoria na visão unificada ou filtrar apenas FIIs clicando na pill "FIIs"
    const fiisBtn = wrapper.findAll('button').find((b) => b.text() === 'FIIs');
    expect(fiisBtn).toBeDefined();
    await fiisBtn!.trigger('click');

    expect(wrapper.text()).toContain('1 ativos listados');
    expect(wrapper.text()).toContain('HGLG11');
    expect(wrapper.text()).not.toContain('TESOURO IPCA+ 2035');
  });

  it('deve emitir navigateToSimulator ao clicar no banner do Simulador de Fases', async () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: mockAssets,
        isPrivacyActive: false,
      },
    });

    // Mudar para a aba evolução onde o banner está localizado
    const evoTabBtn = wrapper.find('[data-testid="invest-subtab-evolution"]');
    await evoTabBtn.trigger('click');

    const simBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Abrir Simulador'));
    expect(simBtn).toBeDefined();
    await simBtn!.trigger('click');

    expect(wrapper.emitted('navigateToSimulator')).toBeTruthy();
  });

  it('deve unificar Carteira e Custódia na mesma visualização sem referências a Carteira XP ou Assessoria', async () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: mockAssets,
        isPrivacyActive: false,
      },
    });

    expect(wrapper.find('[data-testid="invest-subtab-xp"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="invest-subtab-custody"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="xp-portfolio-tab"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Minha carteira');
    expect(wrapper.text()).not.toContain('Carteira XP');
    expect(wrapper.text()).not.toContain('Liberta Digital');
  });

  it('deve permitir editar metas e inserir novas classes no Rebalanceador', async () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: mockAssets,
        isPrivacyActive: false,
      },
    });

    await wrapper.find('[data-testid="invest-subtab-rebalance"]').trigger('click');

    const newClassBtn = wrapper.find('[data-testid="btn-toggle-new-class"]');
    expect(newClassBtn.exists()).toBe(true);
    await newClassBtn.trigger('click');

    await wrapper.find('[data-testid="input-new-class-name"]').setValue('Previdência');
    await wrapper.find('[data-testid="input-new-class-target"]').setValue('15');
    await wrapper.find('[data-testid="btn-save-new-class"]').trigger('click');

    expect(wrapper.text()).toContain('Previdência');
  });

  it('deve exibir botões de editar e excluir ao expandir uma categoria ou acessar a aba Ativos no container unificado', async () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: mockAssets,
        isPrivacyActive: false,
      },
    });

    // Expandir a categoria de Renda Fixa clicando nela
    const rfCategory = wrapper.find('[data-testid="portfolio-category-renda_fixa"]');
    expect(rfCategory.exists()).toBe(true);
    await rfCategory.trigger('click');

    expect(wrapper.text()).toContain('TESOURO IPCA+ 2035');
    expect(wrapper.find('[data-testid="btn-edit-asset-asset-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="btn-delete-asset-asset-1"]').exists()).toBe(true);
  });

  it('deve alternar para a sub-aba Rentabilidade & Evolução XP exibindo o gráfico de montanha e benchmarks', async () => {
    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: mockAssets,
        isPrivacyActive: false,
      },
    });

    const evoTabBtn = wrapper.find('[data-testid="invest-subtab-evolution"]');
    expect(evoTabBtn.exists()).toBe(true);
    await evoTabBtn.trigger('click');

    expect(wrapper.find('[data-testid="xp-evolution-tab"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Rentabilidade e evolução patrimonial');
    expect(wrapper.text()).toContain('Estatísticas no ano');
  });

  it('deve exibir badge API ou Manual nos cards de ativos e o botão de atualizar cotações', async () => {
    const assetsWithSource: Asset[] = [
      {
        ...mockAssets[0],
        priceSource: 'manual',
      },
      {
        ...mockAssets[1],
        priceSource: 'api',
        priceSourceProvider: 'Yahoo Finance',
        priceUpdatedAt: '2027-01-02T02:00:00.000Z',
      },
    ];

    const wrapper = mount(InvestmentsScreen, {
      props: {
        assets: assetsWithSource,
        isPrivacyActive: false,
      },
    });

    expect(wrapper.find('[data-testid="btn-refresh-quotes"]').exists()).toBe(true);

    // Filtra para FIIs (modo Ativos) e verifica o badge API
    const fiisBtn = wrapper.findAll('button').find((b) => b.text() === 'FIIs');
    await fiisBtn!.trigger('click');

    const badge = wrapper.find('[data-testid="asset-price-source-badge"]');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toContain('API');
  });
});
