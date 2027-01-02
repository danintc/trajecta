import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import AddTransactionModal from '@/adapters/in/ui/components/AddTransactionModal.vue';
import { db, clearTestDatabase } from '@/adapters/out/storage/dexie-db';
import { Transaction } from '@/core/domain/transaction.entity';

describe('AddTransactionModal Component (Create & Edit)', () => {
  beforeEach(async () => {
    document.body.innerHTML = '';
    await clearTestDatabase();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('deve renderizar o modal em modo de criação quando transactionToEdit não for informado', () => {
    mount(AddTransactionModal, {
      props: {
        isOpen: true,
      },
      attachTo: document.body,
    });

    const modal = document.body.querySelector('[data-testid="modal-add-transaction"]');
    expect(modal).not.toBeNull();
    expect(document.body.textContent).toContain('Novo Lançamento');
    const submitBtn = document.body.querySelector('[data-testid="btn-submit"]');
    expect(submitBtn?.textContent?.trim()).toBe('Salvar Lançamento');
  });

  it('deve renderizar o modal em modo de edição e preencher os campos com os dados existentes', async () => {
    const tx: Transaction = {
      id: 'tx-edit-1',
      type: 'expense',
      description: 'Conta de Luz Enel',
      amountInCents: 15450,
      date: '2026-09-15',
      categoryId: 'cat-moradia',
      accountOrCard: 'Itaú Corrente',
      isInstallment: false,
      createdAt: '2026-09-15T12:00:00Z',
      updatedAt: '2026-09-15T12:00:00Z',
    };

    mount(AddTransactionModal, {
      props: {
        isOpen: true,
        transactionToEdit: tx,
      },
      attachTo: document.body,
    });

    expect(document.body.textContent).toContain('Editar Lançamento');
    const submitBtn = document.body.querySelector('[data-testid="btn-submit"]');
    expect(submitBtn?.textContent?.trim()).toBe('Salvar Alterações');

    const descInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-description"]');
    expect(descInput?.value).toBe('Conta de Luz Enel');

    const amountInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-amount"]');
    expect(amountInput?.value).toBe('154,50');
  });

  it('deve atualizar a transação existente no Dexie ao submeter a edição', async () => {
    const tx: Transaction = {
      id: 'tx-edit-2',
      type: 'expense',
      description: 'Compra Mercado',
      amountInCents: 5000,
      date: '2026-09-16',
      categoryId: 'cat-alimentacao',
      accountOrCard: 'Cartão Nubank',
      isInstallment: false,
      createdAt: '2026-09-16T12:00:00Z',
      updatedAt: '2026-09-16T12:00:00Z',
    };

    await db.transactions.add(tx);

    const wrapper = mount(AddTransactionModal, {
      props: {
        isOpen: true,
        transactionToEdit: tx,
      },
      attachTo: document.body,
    });

    const descInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-description"]');
    expect(descInput).not.toBeNull();
    descInput!.value = 'Compra Mercado Extra';
    descInput!.dispatchEvent(new Event('input'));

    const form = document.body.querySelector('form');
    expect(form).not.toBeNull();
    form!.dispatchEvent(new Event('submit'));

    // Aguarda processamento assíncrono do Dexie
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(wrapper.emitted('success')).toBeTruthy();
    expect(wrapper.emitted('close')).toBeTruthy();

    const updated = await db.transactions.get('tx-edit-2');
    expect(updated?.description).toBe('Compra Mercado Extra');
  });

  it('deve sanitizar caracteres não numéricos no campo de valor e validar entrada vazia', async () => {
    mount(AddTransactionModal, {
      props: {
        isOpen: true,
      },
      attachTo: document.body,
    });

    const amountInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-amount"]');
    expect(amountInput).not.toBeNull();

    // Simula usuário digitando letras 'swwsws'
    amountInput!.value = 'swwsws';
    amountInput!.dispatchEvent(new Event('input'));

    // O valor deve ser sanitizado para vazio
    expect(amountInput!.value).toBe('');

    // Se digitar letras misturadas com números 'sw12,50abc'
    amountInput!.value = 'sw12,50abc';
    amountInput!.dispatchEvent(new Event('input'));

    // Apenas números e vírgula permanecem
    expect(amountInput!.value).toBe('12,50');

    // Tentar submeter com valor inválido
    amountInput!.value = '';
    amountInput!.dispatchEvent(new Event('input'));

    const descInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-description"]');
    descInput!.value = 'Teste';
    descInput!.dispatchEvent(new Event('input'));

    const form = document.body.querySelector('form');
    form!.dispatchEvent(new Event('submit'));

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.body.textContent).toContain('O valor total deve ser um número válido.');
  });

  it('deve exibir o campo de parcelamento na edição de despesa e converter lançamento à vista em parcelado', async () => {
    const tx: Transaction = {
      id: 'tx-edit-convert',
      type: 'expense',
      description: 'Vivo',
      amountInCents: 12000,
      date: '2027-01-04',
      categoryId: 'cat-alimentacao',
      accountOrCard: 'Cartão Nubank',
      isInstallment: false,
      createdAt: '2027-01-04T12:00:00Z',
      updatedAt: '2027-01-04T12:00:00Z',
    };

    await db.transactions.add(tx);

    const wrapper = mount(AddTransactionModal, {
      props: {
        isOpen: true,
        transactionToEdit: tx,
      },
      attachTo: document.body,
    });

    const installmentSwitch = document.body.querySelector<HTMLInputElement>(
      '[data-testid="switch-installment"]'
    );
    expect(installmentSwitch).not.toBeNull();
    expect(installmentSwitch!.checked).toBe(false);

    // Ativa parcelamento em 3x
    installmentSwitch!.checked = true;
    installmentSwitch!.dispatchEvent(new Event('change'));
    await wrapper.vm.$nextTick();

    const selectInstallments = document.body.querySelector<HTMLSelectElement>(
      '[data-testid="select-installment-count"]'
    );
    expect(selectInstallments).not.toBeNull();
    expect(selectInstallments!.value).toBe('3');

    const form = document.body.querySelector('form');
    form!.dispatchEvent(new Event('submit'));
    await new Promise((resolve) => setTimeout(resolve, 80));

    const allTxs = await db.transactions.toArray();
    expect(allTxs).toHaveLength(3);
    expect(allTxs.every((item) => item.isInstallment && item.totalInstallments === 3)).toBe(true);
    expect(allTxs.reduce((acc, item) => acc + item.amountInCents, 0)).toBe(12000);
    expect(new Set(allTxs.map((item) => item.installmentGroupId)).size).toBe(1);
  });

  it('deve pré-preencher o parcelamento ao editar uma série existente e remover parcelas excedentes ao desmarcar', async () => {
    const groupTxs: Transaction[] = [
      {
        id: 'tx-grp-1',
        type: 'expense',
        description: 'Curso Online',
        amountInCents: 10000,
        date: '2027-01-04',
        categoryId: 'cat-educacao',
        accountOrCard: 'Cartão Nubank',
        isInstallment: true,
        installmentGroupId: 'grp-curso',
        currentInstallment: 1,
        totalInstallments: 3,
        originalPurchaseDate: '2027-01-04',
        createdAt: '2027-01-04T12:00:00Z',
        updatedAt: '2027-01-04T12:00:00Z',
      },
      {
        id: 'tx-grp-2',
        type: 'expense',
        description: 'Curso Online',
        amountInCents: 10000,
        date: '2027-02-04',
        categoryId: 'cat-educacao',
        accountOrCard: 'Cartão Nubank',
        isInstallment: true,
        installmentGroupId: 'grp-curso',
        currentInstallment: 2,
        totalInstallments: 3,
        originalPurchaseDate: '2027-01-04',
        createdAt: '2027-01-04T12:00:00Z',
        updatedAt: '2027-01-04T12:00:00Z',
      },
      {
        id: 'tx-grp-3',
        type: 'expense',
        description: 'Curso Online',
        amountInCents: 10000,
        date: '2027-03-04',
        categoryId: 'cat-educacao',
        accountOrCard: 'Cartão Nubank',
        isInstallment: true,
        installmentGroupId: 'grp-curso',
        currentInstallment: 3,
        totalInstallments: 3,
        originalPurchaseDate: '2027-01-04',
        createdAt: '2027-01-04T12:00:00Z',
        updatedAt: '2027-01-04T12:00:00Z',
      },
    ];

    await db.transactions.bulkAdd(groupTxs);

    const wrapper = mount(AddTransactionModal, {
      props: {
        isOpen: true,
        transactionToEdit: groupTxs[1],
      },
      attachTo: document.body,
    });

    await new Promise((resolve) => setTimeout(resolve, 60));
    await wrapper.vm.$nextTick();

    const installmentSwitch = document.body.querySelector<HTMLInputElement>(
      '[data-testid="switch-installment"]'
    );
    const amountInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-amount"]');
    const dateInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-date"]');

    expect(installmentSwitch?.checked).toBe(true);
    expect(amountInput?.value).toBe('300,00');
    expect(dateInput?.value).toBe('2027-01-04');

    // Desmarca parcelamento para converter de volta em lançamento único
    installmentSwitch!.checked = false;
    installmentSwitch!.dispatchEvent(new Event('change'));
    await wrapper.vm.$nextTick();

    const form = document.body.querySelector('form');
    form!.dispatchEvent(new Event('submit'));
    await new Promise((resolve) => setTimeout(resolve, 80));

    const remaining = await db.transactions.toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].isInstallment).toBe(false);
    expect(remaining[0].amountInCents).toBe(30000);
    expect(remaining[0].installmentGroupId).toBeUndefined();
  });

  it('deve aplicar classes de contenção e alinhamento consistentes nos campos de valor e data', () => {
    mount(AddTransactionModal, {
      props: {
        isOpen: true,
      },
      attachTo: document.body,
    });

    const amountInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-amount"]');
    const dateInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-date"]');

    expect(amountInput?.className).toContain('h-10');
    expect(amountInput?.className).toContain('min-w-0');
    expect(amountInput?.className).toContain('max-w-full');

    expect(dateInput?.className).toContain('h-10');
    expect(dateInput?.className).toContain('flex');
    expect(dateInput?.className).toContain('items-center');
    expect(dateInput?.className).toContain('min-w-0');
    expect(dateInput?.className).toContain('max-w-full');
    expect(dateInput?.className).toContain('appearance-none');
    expect(dateInput?.className).toContain('text-left');
  });

  it('deve permitir selecionar qualquer quantidade de parcelas como 11x e gerar 11 lançamentos', async () => {
    const wrapper = mount(AddTransactionModal, {
      props: {
        isOpen: true,
      },
      attachTo: document.body,
    });

    const descInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-description"]');
    descInput!.value = 'Vivo';
    descInput!.dispatchEvent(new Event('input'));

    const amountInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-amount"]');
    amountInput!.value = '440';
    amountInput!.dispatchEvent(new Event('input'));

    const installmentSwitch = document.body.querySelector<HTMLInputElement>(
      '[data-testid="switch-installment"]'
    );
    installmentSwitch!.checked = true;
    installmentSwitch!.dispatchEvent(new Event('change'));
    await wrapper.vm.$nextTick();

    const selectInstallments = document.body.querySelector<HTMLSelectElement>(
      '[data-testid="select-installment-count"]'
    );
    expect(selectInstallments).not.toBeNull();

    const optionValues = Array.from(selectInstallments!.options).map((opt) => Number(opt.value));
    expect(optionValues).toContain(7);
    expect(optionValues).toContain(9);
    expect(optionValues).toContain(11);
    expect(optionValues).toContain(60);

    selectInstallments!.value = '11';
    selectInstallments!.dispatchEvent(new Event('change'));
    await wrapper.vm.$nextTick();

    const form = document.body.querySelector('form');
    form!.dispatchEvent(new Event('submit'));
    await new Promise((resolve) => setTimeout(resolve, 80));

    const allTxs = await db.transactions.toArray();
    expect(allTxs).toHaveLength(11);
    expect(allTxs.every((item) => item.isInstallment && item.totalInstallments === 11)).toBe(true);
    expect(allTxs.reduce((acc, item) => acc + item.amountInCents, 0)).toBe(44000);
  });
});
