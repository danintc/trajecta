import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises, DOMWrapper } from '@vue/test-utils';
import XpEvolutionTab from '@/adapters/in/ui/components/XpEvolutionTab.vue';
import { clearTestDatabase, db } from '@/adapters/out/storage/dexie-db';
import { cloudSyncService } from '@/adapters/out/storage/cloud-sync.service';
import type { MonthlySnapshot } from '@/core/domain/snapshot.entity';
import type { Transaction } from '@/core/domain/transaction.entity';

describe('XpEvolutionTab Component (Estilo XP Prints 1, 2 e 3)', () => {
  it('deve renderizar a estrutura completa de Rentabilidade e Evolução Patrimonial', () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    expect(wrapper.find('[data-testid="xp-evolution-tab"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Rentabilidade e evolução patrimonial');
    expect(wrapper.text()).toContain('Rentabilidade');
    expect(wrapper.text()).toContain('Patrimônio');
    expect(wrapper.text()).toContain('Detalhes da rentabilidade');
    expect(wrapper.text()).toContain('Evolução');
    expect(wrapper.text()).toContain('Detalhes da evolução');
    expect(wrapper.text()).toContain('Estatísticas no ano');
  });

  it('deve renderizar o gráfico de montanha com gradiente linear e crista', () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    expect(wrapper.find('linearGradient#xpMountainGradient').exists()).toBe(true);
    expect(wrapper.find('filter#xpMountainGlow').exists()).toBe(true);
    const paths = wrapper.findAll('path');
    expect(paths.length).toBeGreaterThanOrEqual(2);
  });

  it('deve permitir alternar entre Rentabilidade e Patrimônio', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Padrão é rentabilidade
    expect(wrapper.text()).toContain('Rentabilidade • De 01/01/2026');

    // Alternar para Patrimônio
    const patBtn = wrapper.findAll('button').find((b) => b.text() === 'Patrimônio');
    expect(patBtn).toBeDefined();
    await patBtn!.trigger('click');

    expect(wrapper.text()).toContain('Patrimônio • De 01/01/2026');
  });

  it('deve disponibilizar e permitir trocar entre múltiplos benchmarks (IBOV, SP500, NASDAQ, IPCA, Dólar, etc.)', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    const selects = wrapper.findAll('select');
    // Segundo select é o seletor de benchmark
    const benchmarkSelect = selects.at(1);
    expect(benchmarkSelect).toBeDefined();

    // Mudar para Ibovespa
    await benchmarkSelect!.setValue('ibov');
    expect(wrapper.text()).toContain('IBOV');
    expect(wrapper.text()).toContain('12,40%');

    // Mudar para S&P 500
    await benchmarkSelect!.setValue('sp500');
    expect(wrapper.text()).toContain('SP500');
    expect(wrapper.text()).toContain('17,80%');

    // Mudar para Nasdaq
    await benchmarkSelect!.setValue('nasdaq');
    expect(wrapper.text()).toContain('NASDAQ');
    expect(wrapper.text()).toContain('21,50%');

    // Mudar para IPCA + 6%
    await benchmarkSelect!.setValue('ipca_plus_6');
    expect(wrapper.text()).toContain('IPCA+6');
    expect(wrapper.text()).toContain('10,40%');

    // Mudar para Poupança
    await benchmarkSelect!.setValue('poupanca');
    expect(wrapper.text()).toContain('POUPANÇA');
    expect(wrapper.text()).toContain('6,15%');
  });

  it('deve exibir a tabela completa de Detalhes da Evolução e Estatísticas no ano', () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Detalhes da evolução (Print 2)
    expect(wrapper.text()).toContain('Patrimônio inicial');
    expect(wrapper.text()).toContain('Movimentações');
    expect(wrapper.text()).toContain('Variação em R$');
    expect(wrapper.text()).toContain('Imposto de Renda pago');
    expect(wrapper.text()).toContain('Patrimônio Final');
    expect(wrapper.text()).toContain('Variação em %');
    expect(wrapper.text()).toContain('Variação em % do CDI');
    expect(wrapper.text()).toContain('Var. líquida de IR em % do CDI');

    // Estatísticas no ano (Print 3)
    expect(wrapper.text()).toContain('Meses positivos');
    expect(wrapper.text()).toContain('Meses negativos');
    expect(wrapper.text()).toContain('Rentabilidade mensal max.');
    expect(wrapper.text()).toContain('Rentabilidade mensal min.');
    expect(wrapper.text()).toContain('Meses acima do CDI');
    expect(wrapper.text()).toContain('Meses abaixo do CDI');
    expect(wrapper.text()).toContain('Volatilidade');
    expect(wrapper.text()).toContain('23,01%');
  });

  it('deve abrir o modal educativo "Entenda o cálculo da evolução patrimonial" teleportado para o body', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    const infoBtn = wrapper.findAll('button').find((b) => b.text().includes('Entenda o cálculo'));
    expect(infoBtn).toBeDefined();
    await infoBtn!.trigger('click');

    const modal = document.body.querySelector('[data-testid="modal-calculation-info"]');
    expect(modal).not.toBeNull();
    expect(wrapper.find('[data-testid="modal-calculation-info"]').exists()).toBe(false);
    expect(modal!.textContent).toContain('Cálculo da Evolução Patrimonial');
    expect(modal!.textContent).toContain('TWR (Time-Weighted Rate of Return)');
    expect(modal!.textContent).toContain('Neutralização de Fluxo de Caixa');

    wrapper.unmount();
  });

  it('deve mostrar o valor de cada coordenada ao passar o mouse/dedo ou clicar e atualizar todos os dados abaixo para o ponto selecionado', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Estado inicial (último ponto: De 01/01/2026 Até 09/10/2026, 9,35%)
    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('9,35%');
    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe('De 01/01/2026 Até 09/10/2026');
    expect(wrapper.find('[data-testid="evolution-point-info"]').text()).toContain('Outubro/26');
    expect(wrapper.find('[data-testid="btn-clear-evolution-point"]').exists()).toBe(false);

    // Passar sobre a coordenada 0 (Jan/26 - Janeiro/26)
    const point0 = wrapper.find('[data-testid="evolution-chart-point-0"]');
    expect(point0.exists()).toBe(true);
    await point0.trigger('mouseenter');

    // Badge flutuante e barra de ponto selecionado devem aparecer com o valor daquele ponto (9.35 * 0.82 = 7.67%)
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('Janeiro/26');
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('7,67%');
    expect(wrapper.find('[data-testid="evolution-active-guide-line"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="evolution-point-info"]').exists()).toBe(true);

    // Todos os dados abaixo devem refletir o ponto 0 (Janeiro/26)
    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('7,67%');
    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe('De 01/01/2026 Até Janeiro/26');
    expect(wrapper.find('[data-testid="details-profit-value"]').text()).toContain('1.579,65');
    expect(wrapper.find('[data-testid="evolution-bar-info"]').text()).toContain('Janeiro/26');

    // Passar para a coordenada 4 (Mai/26 - Maio/26, 9.35 * 0.96 = 8.98%)
    const point4 = wrapper.find('[data-testid="evolution-chart-point-4"]');
    await point4.trigger('mouseenter');

    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('Maio/26');
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('8,98%');
    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('8,98%');
    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe('De 01/01/2026 Até Maio/26');
    expect(wrapper.find('[data-testid="evolution-bar-info"]').text()).toContain('Maio/26');

    // Clicar na coordenada 4 para fixar (pin) o ponto mesmo após tirar o mouse
    await point4.trigger('click');
    await point4.trigger('mouseleave');

    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('8,98%');
    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe('De 01/01/2026 Até Maio/26');

    // Limpar seleção pelo botão "Limpar seleção"
    const clearBtn = wrapper.find('[data-testid="btn-clear-evolution-point"]');
    expect(clearBtn.exists()).toBe(true);
    await clearBtn.trigger('click');

    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe('De 01/01/2026 Até 09/10/2026');
    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('9,35%');
  });

  it('deve atualizar a coordenada selecionada ao tocar (touchstart) nos pontos do gráfico e no modo Patrimônio', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Alternar para modo Patrimônio
    const patBtn = wrapper.findAll('button').find((b) => b.text() === 'Patrimônio');
    await patBtn!.trigger('click');

    // Tocar na coordenada 2 (Mar/26 - Março/26, 2252959 * 0.81 = 1824897 -> R$ 18.248,97)
    const point2 = wrapper.find('[data-testid="evolution-chart-point-2"]');
    await point2.trigger('touchstart');

    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe('De 01/01/2026 Até Março/26');
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('18.248,97');
    expect(wrapper.find('[data-testid="evolution-header-primary-value"]').text()).toContain('18.248,97');
  });

  it('deve atualizar Detalhes da Evolução e Patrimônio Final ao selecionar qualquer mês no gráfico de barras', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Inicialmente Maio está pré-selecionado (index 4: +12,07%, +R$ 2.710,00)
    expect(wrapper.text()).toContain('Detalhes da evolução');
    expect(wrapper.text()).toContain('Maio/26');
    expect(wrapper.text()).toContain('2.710,00');
    expect(wrapper.text()).toContain('12,07%');

    // Clicar na barra do mês de Janeiro (index 0: -4.1%, -R$ 920,00)
    const bar0 = wrapper.find('[data-testid="evolution-bar-0"]');
    expect(bar0.exists()).toBe(true);
    await bar0.trigger('click');

    // Deve atualizar os detalhes da evolução e patrimônio final para Janeiro/26
    expect(wrapper.text()).toContain('Janeiro/26');
    expect(wrapper.text()).toContain('920,00');
    expect(wrapper.text()).toContain('4,10%');

    // Clicar na barra do mês de Outubro (index 9: -1.9%, -R$ 420,00)
    const bar9 = wrapper.find('[data-testid="evolution-bar-9"]');
    expect(bar9.exists()).toBe(true);
    await bar9.trigger('click');

    expect(wrapper.text()).toContain('Outubro/26');
    expect(wrapper.text()).toContain('420,00');
    expect(wrapper.text()).toContain('1,90%');
  });

  it('deve possuir transparência e evitar quebra de strings na informação flutuante do gráfico', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Passar o mouse no ponto 4
    const point4 = wrapper.find('[data-testid="evolution-chart-point-4"]');
    await point4.trigger('mouseenter');

    const floatingBox = wrapper.find('[data-testid="evolution-chart-floating-value"]');
    expect(floatingBox.exists()).toBe(true);

    // Deve possuir classes de transparência (bg com opacidade reduzida e backdrop-blur)
    expect(floatingBox.classes()).toContain('backdrop-blur-md');
    // Deve conter classes para evitar quebras inadequadas de strings
    const pinSpan = floatingBox.find('span');
    expect(pinSpan.classes()).toContain('whitespace-nowrap');
  });

  it('deve renderizar a aba dedicada Histórico & Fluxo (2020–2026) em cards, filtrar os 76 meses e validar o valor acumulado real', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    // Nas abas Rentabilidade/Patrimônio, a listagem de 76 meses fica oculta para não poluir a tela
    expect(wrapper.find('[data-testid="evolution-historical-ledger-section"]').exists()).toBe(false);

    // Clicar na 3ª aba dedicada: Histórico & Fluxo
    const histTab = wrapper.find('[data-testid="tab-mode-historico"]');
    expect(histTab.exists()).toBe(true);
    await histTab.trigger('click');

    expect(wrapper.find('[data-testid="evolution-historical-ledger-section"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('18.142,59');
    expect(wrapper.text()).toContain('+63,84%');
    expect(wrapper.text()).toContain('+2587,10%');
    expect(wrapper.text()).toContain('Média Anual: +276,14%');

    // Filtrar todos os 76 meses em cards
    await wrapper.find('[data-testid="ledger-filter-ALL"]').trigger('click');
    expect(wrapper.text()).toContain('Exibindo 76 meses');
    expect(wrapper.findAll('[data-testid="ledger-month-card"]')).toHaveLength(76);
    expect(wrapper.text()).toContain('07/2020');
    expect(wrapper.text()).toContain('Analista de Software I');

    // Ativar curva 2020–2026 no gráfico (volta automaticamente para o gráfico com since_2020)
    await wrapper.find('[data-testid="btn-activate-since-2020"]').trigger('click');
    expect(wrapper.find('[data-testid="details-reference-date"]').text()).toBe(
      'De 01/07/2020 Até 31/10/2026'
    );

    // Clicar no botão para voltar ao Balanço Patrimonial & Net Worth
    await wrapper.find('[data-testid="btn-evolution-goto-home"]').trigger('click');
    expect(wrapper.emitted('navigateToHome')).toBeTruthy();
  });

  it('deve manter a mesma rentabilidade (63,84%) e percentual do benchmark (92,48% do CDI) tanto na aba Rentabilidade quanto na aba Patrimônio em Desde o início (07/2020)', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    const periodSelect = wrapper.find('[data-testid="select-evolution-period"]');
    await periodSelect.setValue('since_2020');

    // Na aba Rentabilidade: 63,84% de retorno, 92,48% do CDI e índice CDI +69,03%
    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('63,84%');
    expect(wrapper.text()).toContain('92,48% do CDI');
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('92,48% do CDI');
    expect(wrapper.find('[data-testid="evolution-chart-floating-value"]').text()).toContain('69,03%');
    expect(wrapper.find('[data-testid="evolution-point-info"]').text()).toContain('92,48% do CDI');

    // Ao alternar para a aba Patrimônio, não deve distorcer para 3747,79% do CDI
    await wrapper.find('[data-testid="tab-mode-patrimonio"]').trigger('click');
    expect(wrapper.find('[data-testid="evolution-header-primary-value"]').text()).toContain('46.563,38');
    expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('63,84%');
    expect(wrapper.text()).toContain('92,48% do CDI');
    expect(wrapper.text()).not.toContain('3747,79% do CDI');
  });

  it('deve conter scroll horizontal sem vazar do container no gráfico de barras quando um período grande (76 meses) for selecionado', async () => {
    const wrapper = mount(XpEvolutionTab, {
      props: {
        assets: [],
        isPrivacyActive: false,
      },
    });

    const periodSelect = wrapper.find('[data-testid="select-evolution-period"]');
    await periodSelect.setValue('since_2020');

    const scrollContainer = wrapper.find('[data-testid="evolution-bars-scroll-container"]');
    expect(scrollContainer.exists()).toBe(true);
    expect(scrollContainer.classes()).toContain('overflow-x-auto');

    const bar0 = wrapper.find('[data-testid="evolution-bar-0"]');
    expect(bar0.exists()).toBe(true);
    expect(bar0.classes()).toContain('shrink-0');
  });

  describe('Fechamento Automático (Nov/Dez) e Edição de Cards no Histórico & Fluxo', () => {
    beforeEach(async () => {
      vi.restoreAllMocks();
      await clearTestDatabase();
      vi.spyOn(cloudSyncService, 'upsertSnapshots').mockResolvedValue();
    });

    it('deve incluir automaticamente os meses subsequentes (ex: Novembro fechado e Dezembro em andamento) com base nas transações e fechamento anterior', async () => {
      const snapshotsEndingOct: MonthlySnapshot[] = [
        {
          yearMonth: '2026-10',
          incomeRealizedInCents: 1050312,
          expensesRealizedInCents: 780514,
          savingsRatePercent: 25.7,
          installmentsCommitmentInCents: 0,
          portfolioTotalValueInCents: 4656338,
          accountsBalanceInCents: 1050312,
          netWorthTotalInCents: 4656338,
          updatedAt: '2026-10-31T23:59:59Z',
        },
      ];

      const txsNovDec: Transaction[] = [
        {
          id: 'tx-nov-inc',
          type: 'income',
          description: 'Salário Novembro',
          amountInCents: 800000, // R$ 8.000,00
          date: '2026-11-05',
          categoryId: 'cat-salario',
          accountOrCard: 'Conta Principal',
          isInstallment: false,
          createdAt: '2026-11-05T10:00:00Z',
          updatedAt: '2026-11-05T10:00:00Z',
        },
        {
          id: 'tx-nov-exp',
          type: 'expense',
          description: 'Despesas Novembro',
          amountInCents: 300000, // R$ 3.000,00
          date: '2026-11-20',
          categoryId: 'cat-alimentacao',
          accountOrCard: 'Cartão',
          isInstallment: false,
          createdAt: '2026-11-20T10:00:00Z',
          updatedAt: '2026-11-20T10:00:00Z',
        },
        {
          id: 'tx-dec-exp',
          type: 'expense',
          description: 'Café Dezembro (mês incompleto)',
          amountInCents: 5000, // R$ 50,00
          date: '2026-12-01',
          categoryId: 'cat-alimentacao',
          accountOrCard: 'Cartão',
          isInstallment: false,
          createdAt: '2026-12-01T10:00:00Z',
          updatedAt: '2026-12-01T10:00:00Z',
        },
      ];

      const wrapper = mount(XpEvolutionTab, {
        props: {
          assets: [],
          isPrivacyActive: false,
          snapshots: snapshotsEndingOct,
          transactions: txsNovDec,
        },
      });

      await wrapper.find('[data-testid="tab-mode-historico"]').trigger('click');

      const cards = wrapper.findAll('[data-testid="ledger-month-card"]');
      const yearMonths = cards.map((c) => c.attributes('data-year-month'));

      // Deve conter 2026-10 (salvo), 2026-11 (fechamento automático) e 2026-12 (em andamento)
      expect(yearMonths).toContain('2026-10');
      expect(yearMonths).toContain('2026-11');
      expect(yearMonths).toContain('2026-12');

      const novCard = cards.find((c) => c.attributes('data-year-month') === '2026-11');
      expect(novCard).toBeDefined();
      // Patr. inicial Nov = 46.563,38 | Entradas = 8.000,00 | Saídas = 3.000,00 | Patr. final = 51.563,38
      expect(novCard!.text()).toContain('46.563,38');
      expect(novCard!.text()).toContain('8.000,00');
      expect(novCard!.text()).toContain('3.000,00');
      expect(novCard!.text()).toContain('51.563,38');
      expect(novCard!.find('[data-testid="badge-month-auto"]').exists()).toBe(true);

      const decCard = cards.find((c) => c.attributes('data-year-month') === '2026-12');
      expect(decCard).toBeDefined();
      // Patr. inicial Dez = 51.563,38 | Saídas = 50,00 | Patr. final = 51.513,38 | Badge "Em andamento"
      expect(decCard!.text()).toContain('51.563,38');
      expect(decCard!.text()).toContain('50,00');
      expect(decCard!.text()).toContain('51.513,38');
      expect(decCard!.find('[data-testid="badge-month-in-progress"]').exists()).toBe(true);
    });

    it('deve permitir editar um card mensal, recalcular automaticamente e salvar o fechamento no banco', async () => {
      const snapshots: MonthlySnapshot[] = [
        {
          yearMonth: '2026-10',
          incomeRealizedInCents: 1000000,
          expensesRealizedInCents: 400000,
          savingsRatePercent: 60,
          installmentsCommitmentInCents: 0,
          portfolioTotalValueInCents: 4000000,
          accountsBalanceInCents: 1000000,
          netWorthTotalInCents: 4000000,
          updatedAt: '2026-10-31T23:59:59Z',
        },
      ];

      const wrapper = mount(XpEvolutionTab, {
        props: {
          assets: [],
          isPrivacyActive: false,
          snapshots,
          transactions: [],
        },
      });

      await wrapper.find('[data-testid="tab-mode-historico"]').trigger('click');

      // Abrir modal de edição de Novembro (2026-11)
      const editBtn = wrapper.find('[data-testid="btn-edit-ledger-month-2026-11"]');
      expect(editBtn.exists()).toBe(true);
      await editBtn.trigger('click');

      // Deve ser teleportado para document.body (fora da árvore do componente para não ficar preso por transforms)
      expect(wrapper.find('[data-testid="modal-edit-ledger-month"]').exists()).toBe(false);
      const modalEl = document.body.querySelector('[data-testid="modal-edit-ledger-month"]');
      expect(modalEl).not.toBeNull();
      const modal = new DOMWrapper(modalEl as HTMLElement);

      // Alterar Patrimônio Final e Entradas
      const finalInput = modal.find('[data-testid="input-edit-month-final"]');
      await finalInput.setValue('45.000,00');
      const incomeInput = modal.find('[data-testid="input-edit-month-income"]');
      await incomeInput.setValue('7.500,00');
      const expensesInput = modal.find('[data-testid="input-edit-month-expenses"]');
      await expensesInput.setValue('2.500,00');

      await modal.find('[data-testid="btn-save-ledger-month"]').trigger('click');
      await flushPromises();

      // Modal fecha, emite refreshData e persiste no Dexie
      await vi.waitFor(() => {
        expect(document.body.querySelector('[data-testid="modal-edit-ledger-month"]')).toBeNull();
      });
      expect(wrapper.emitted('refreshData')).toBeTruthy();
      expect(cloudSyncService.upsertSnapshots).toHaveBeenCalledTimes(1);

      const saved = await db.snapshots.get('2026-11');
      expect(saved).toBeDefined();
      expect(saved!.netWorthTotalInCents).toBe(4500000);
      expect(saved!.incomeRealizedInCents).toBe(750000);
      expect(saved!.expensesRealizedInCents).toBe(250000);
      expect(saved!.isManualOverride).toBe(true);

      // Card atualizado imediatamente na UI com badge "Editado"
      const novCard = wrapper
        .findAll('[data-testid="ledger-month-card"]')
        .find((c) => c.attributes('data-year-month') === '2026-11');
      expect(novCard!.text()).toContain('45.000,00');
      expect(novCard!.find('[data-testid="badge-month-edited"]').exists()).toBe(true);

      wrapper.unmount();
    });

    it('deve sincronizar o Patrimônio Final com a Carteira+Caixa da Home e neutralizar aportes automáticos da Rentabilidade (sem inflar % do CDI)', async () => {
      const snapshots2026: MonthlySnapshot[] = [
        {
          yearMonth: '2026-01',
          incomeRealizedInCents: 457627,
          expensesRealizedInCents: 930387,
          savingsRatePercent: 0,
          installmentsCommitmentInCents: 0,
          portfolioTotalValueInCents: 2919995,
          accountsBalanceInCents: 457627,
          netWorthTotalInCents: 2919995,
          initialNetWorthInCents: 3423457,
          updatedAt: '2026-01-31T23:59:59Z',
        },
        {
          yearMonth: '2026-10',
          incomeRealizedInCents: 1050312,
          expensesRealizedInCents: 780514,
          savingsRatePercent: 25.7,
          installmentsCommitmentInCents: 0,
          portfolioTotalValueInCents: 4656338,
          accountsBalanceInCents: 1050312,
          netWorthTotalInCents: 4656338,
          updatedAt: '2026-10-31T23:59:59Z',
        },
      ];

      const assets = [
        {
          id: 'asset-res',
          tickerOrName: 'Reserva XP',
          assetClass: 'reserva_emergencia' as const,
          institution: 'XP',
          totalQuantity: 1,
          averagePriceInCents: 748488,
          currentPriceInCents: 748488,
          targetPercent: 15,
          createdAt: '2026-10-01T12:00:00Z',
          updatedAt: '2026-10-01T12:00:00Z',
        },
        {
          id: 'asset-eq',
          tickerOrName: 'Carteira Restante',
          assetClass: 'internacional' as const,
          institution: 'XP',
          totalQuantity: 1,
          averagePriceInCents: 3907651,
          currentPriceInCents: 3907651,
          targetPercent: 85,
          createdAt: '2026-10-01T12:00:00Z',
          updatedAt: '2026-10-01T12:00:00Z',
        },
      ];

      const txsNovDec: Transaction[] = [
        {
          id: 'tx-nov-inc',
          type: 'income',
          description: 'Salário Nov',
          amountInCents: 510000,
          date: '2026-11-05',
          categoryId: 'cat-salario',
          accountOrCard: 'Conta Principal',
          isInstallment: false,
          createdAt: '2026-11-05T10:00:00Z',
          updatedAt: '2026-11-05T10:00:00Z',
        },
        {
          id: 'tx-nov-exp',
          type: 'expense',
          description: 'Gastos Nov',
          amountInCents: 32838,
          date: '2026-11-20',
          categoryId: 'cat-outros',
          accountOrCard: 'Cartão',
          isInstallment: false,
          createdAt: '2026-11-20T10:00:00Z',
          updatedAt: '2026-11-20T10:00:00Z',
        },
        {
          id: 'tx-dec-inc',
          type: 'income',
          description: 'Salário Dez',
          amountInCents: 1020000,
          date: '2026-12-05',
          categoryId: 'cat-salario',
          accountOrCard: 'Conta Principal',
          isInstallment: false,
          createdAt: '2026-12-05T10:00:00Z',
          updatedAt: '2026-12-05T10:00:00Z',
        },
        {
          id: 'tx-dec-exp',
          type: 'expense',
          description: 'Gastos Dez',
          amountInCents: 32838,
          date: '2026-12-20',
          categoryId: 'cat-outros',
          accountOrCard: 'Cartão',
          isInstallment: false,
          createdAt: '2026-12-20T10:00:00Z',
          updatedAt: '2026-12-20T10:00:00Z',
        },
      ];

      const wrapper = mount(XpEvolutionTab, {
        props: {
          assets,
          isPrivacyActive: false,
          snapshots: snapshots2026,
          transactions: txsNovDec,
        },
      });

      // Na aba Rentabilidade: aportes de Nov/Dez (+14.643,24) são neutralizados -> lucro real ~12.326,82 (29,66%, não 78,79% / 722,84% do CDI)
      expect(wrapper.find('[data-testid="evolution-header-primary-value"]').text()).toContain('12.326,82');
      expect(wrapper.find('[data-testid="evolution-header-profit-pct"]').text()).toContain('29,66%');
      expect(wrapper.text()).not.toContain('722,84% do CDI');

      // Na aba Patrimônio: exatamente o mesmo valor consolidado da Home (R$ 61.204,63)
      await wrapper.find('[data-testid="tab-mode-patrimonio"]').trigger('click');
      expect(wrapper.find('[data-testid="evolution-header-primary-value"]').text()).toContain('61.204,63');

      // Na aba Histórico & Fluxo: card 12/2026 também fecha em R$ 61.204,63
      await wrapper.find('[data-testid="tab-mode-historico"]').trigger('click');
      const decCard = wrapper
        .findAll('[data-testid="ledger-month-card"]')
        .find((c) => c.attributes('data-year-month') === '2026-12');
      expect(decCard).toBeDefined();
      expect(decCard!.text()).toContain('61.204,63');
    });
  });
});

