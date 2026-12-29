export interface NetWorthCalculationInput {
  accountsBalanceInCents: number;
  portfolioTotalValueInCents: number;
  openBillsInCents: number;
  futureInstallmentsInCents: number;
}

export interface NetWorthResult {
  totalAssetsInCents: number;
  totalLiabilitiesInCents: number;
  netWorthTotalInCents: number;
}

/**
 * Motor de Consolidação de Patrimônio Líquido (Net Worth)
 * Net Worth = (Investimentos + Saldos) - (Faturas Abertas + Parcelas Futuras)
 */
export function calculateNetWorth(
  input: NetWorthCalculationInput
): NetWorthResult {
  const {
    accountsBalanceInCents,
    portfolioTotalValueInCents,
    openBillsInCents,
    futureInstallmentsInCents,
  } = input;

  const totalAssetsInCents =
    accountsBalanceInCents + portfolioTotalValueInCents;
  const totalLiabilitiesInCents =
    openBillsInCents + futureInstallmentsInCents;
  const netWorthTotalInCents =
    totalAssetsInCents - totalLiabilitiesInCents;

  return {
    totalAssetsInCents,
    totalLiabilitiesInCents,
    netWorthTotalInCents,
  };
}

/**
 * Taxa de Poupança com blindagem contra 0/0.
 */
export function calculateSavingsRate(
  incomeInCents: number,
  expensesInCents: number
): number {
  if (incomeInCents <= 0) {
    return 0; // Clean slate safe: nunca divisão por zero
  }

  const savedInCents = incomeInCents - expensesInCents;
  const rate = (savedInCents / incomeInCents) * 100;
  return Number(rate.toFixed(1));
}

export interface ConsolidatedNetWorthInput {
  assets: Array<{
    assetClass: string;
    totalQuantity: number;
    currentPriceInCents: number;
  }>;
  transactions: Array<{
    date: string;
    type: string;
    amountInCents: number;
    isInstallment?: boolean;
  }>;
  snapshots?: Array<{
    yearMonth: string;
  }>;
  referenceDate?: Date;
}

export interface ConsolidatedNetWorthResult extends NetWorthResult {
  portfolioTotalInCents: number;
  accountsBalanceInCents: number;
  currentMonthBillsInCents: number;
  futureInstallmentsInCents: number;
}

/**
 * Calcula o Patrimônio Líquido consolidado em tempo real (fonte única de verdade
 * entre Início, Gráfico de Evolução e Carteira).
 *
 * Regras de consistência:
 * - Quando há ativo de `reserva_emergencia`, evita dupla contagem com transações
 *   anteriores ao último snapshot salvo, mas inclui o saldo de caixa líquido dos
 *   meses subsequentes (pós-snapshot) ainda não refletidos nos ativos.
 * - Despesas do mês vigente entram em `currentMonthBillsInCents` (Passivos) e não
 *   são abatidas novamente de `accountsBalanceInCents`, evitando dupla dedução.
 */
export function calculateConsolidatedNetWorth(
  input: ConsolidatedNetWorthInput
): ConsolidatedNetWorthResult {
  const refDate = input.referenceDate ?? new Date();
  const yyyy = refDate.getFullYear();
  const mm = String(refDate.getMonth() + 1).padStart(2, '0');
  const dd = String(refDate.getDate()).padStart(2, '0');
  const currentYearMonth = `${yyyy}-${mm}`;
  const todayStr = `${yyyy}-${mm}-${dd}`;

  const portfolioTotalInCents = input.assets.reduce(
    (acc, a) => acc + a.totalQuantity * a.currentPriceInCents,
    0
  );

  const futureInstallmentsInCents = input.transactions
    .filter((t) => t.isInstallment && t.date > todayStr)
    .reduce((acc, t) => acc + t.amountInCents, 0);

  const currentMonthBillsInCents = input.transactions
    .filter((t) => t.type === 'expense' && t.date.startsWith(currentYearMonth))
    .reduce((acc, t) => acc + t.amountInCents, 0);

  const hasEmergencyReserve = input.assets.some(
    (a) => a.assetClass === 'reserva_emergencia'
  );

  const savedSnapshotYms = (input.snapshots || [])
    .map((s) => s.yearMonth)
    .filter((ym) => /^\d{4}-\d{2}$/.test(ym))
    .sort((a, b) => a.localeCompare(b));
  const lastSavedSnapshotYm =
    savedSnapshotYms.length > 0
      ? savedSnapshotYms[savedSnapshotYms.length - 1]
      : null;

  let accountsBalanceInCents = 0;

  if (hasEmergencyReserve) {
    // Se já há reserva de emergência cadastrada na carteira, evita dupla contagem com o passado,
    // mas incorpora o fluxo de caixa dos meses posteriores ao último snapshot salvo.
    if (lastSavedSnapshotYm && lastSavedSnapshotYm < currentYearMonth) {
      let postInc = 0;
      let postExp = 0;
      for (const t of input.transactions) {
        if (!t.date) continue;
        const ym = t.date.slice(0, 7);
        if (ym > lastSavedSnapshotYm && ym <= currentYearMonth) {
          if (t.type === 'income' || t.type === 'dividend') {
            postInc += t.amountInCents;
          } else if (t.type === 'expense' && ym < currentYearMonth) {
            // Despesas do mês vigente já são deduzidas em currentMonthBillsInCents
            postExp += t.amountInCents;
          }
        }
      }
      accountsBalanceInCents = Math.max(0, postInc - postExp);
    }
  } else {
    let inc = 0;
    let exp = 0;
    for (const t of input.transactions) {
      if (!t.date) continue;
      const ym = t.date.slice(0, 7);
      if (ym <= currentYearMonth) {
        if (t.type === 'income' || t.type === 'dividend') {
          inc += t.amountInCents;
        } else if (t.type === 'expense' && ym < currentYearMonth) {
          // Despesas do mês vigente já são deduzidas em currentMonthBillsInCents
          exp += t.amountInCents;
        }
      }
    }
    accountsBalanceInCents = Math.max(0, inc - exp);
  }

  const nw = calculateNetWorth({
    accountsBalanceInCents,
    portfolioTotalValueInCents: portfolioTotalInCents,
    openBillsInCents: currentMonthBillsInCents,
    futureInstallmentsInCents,
  });

  return {
    ...nw,
    portfolioTotalInCents,
    accountsBalanceInCents,
    currentMonthBillsInCents,
    futureInstallmentsInCents,
  };
}

