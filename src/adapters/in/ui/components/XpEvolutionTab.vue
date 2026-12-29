<script setup lang="ts">
import { ref, computed } from 'vue';
import {
  formatCentsToBrl,
  parseBrlToCents,
  sanitizeCurrencyInput,
  normalizeCurrencyOnBlur,
} from '@/shared/utils/currency';
import {
  BenchmarkType,
  BENCHMARK_LIST,
  getBenchmark,
  calculatePercentOfBenchmark,
} from '@/shared/constants/benchmarks';
import {
  deriveUserWealthHistory,
  sliceWealthHistory,
  getCareerMilestoneForMonth,
  computeAutoMonthlyClosing,
  type WealthHistoryEntry,
} from '@/shared/constants/wealth-history';
import { Asset } from '@/core/domain/asset.entity';
import type { Transaction } from '@/core/domain/transaction.entity';
import type { MonthlySnapshot } from '@/core/domain/snapshot.entity';
import type { CareerRecord } from '@/core/domain/career.entity';
import { calculateConsolidatedNetWorth } from '@/core/use-cases/net-worth-engine.use-case';
import { db } from '@/adapters/out/storage/dexie-db';
import { cloudSyncService } from '@/adapters/out/storage/cloud-sync.service';
import AppIcon from '@/shared/components/icons/AppIcon.vue';

export type EvolutionPeriodOption =
  | '2026'
  | '2025'
  | '2024'
  | '2023'
  | '2022'
  | '2021'
  | '2020'
  | 'ytd'
  | '12m'
  | 'all'
  | 'since_2020';

export interface XpEvolutionTabProps {
  assets: Asset[];
  isPrivacyActive: boolean;
  totalInvestedInCents?: number;
  transactions?: Transaction[];
  snapshots?: MonthlySnapshot[];
  careerRecords?: CareerRecord[];
}

const props = withDefaults(defineProps<XpEvolutionTabProps>(), {
  totalInvestedInCents: 2252959, // R$ 22.529,59 padrão XP do print
  transactions: undefined,
  snapshots: undefined,
  careerRecords: undefined,
});

// Overrides locais otimistas para refletir edições imediatamente na UI mesmo antes do refresh do pai
const localSnapshotOverrides = ref<Record<string, MonthlySnapshot>>({});

const effectiveSnapshots = computed<MonthlySnapshot[] | undefined>(() => {
  const overrideEntries = Object.values(localSnapshotOverrides.value);
  if (props.snapshots === undefined) {
    if (overrideEntries.length === 0) return undefined;
    return overrideEntries;
  }
  if (overrideEntries.length === 0) return props.snapshots;

  const map = new Map<string, MonthlySnapshot>();
  for (const s of props.snapshots) {
    map.set(s.yearMonth, s);
  }
  for (const ov of overrideEntries) {
    const existing = map.get(ov.yearMonth);
    if (!existing || ov.updatedAt >= existing.updatedAt) {
      map.set(ov.yearMonth, ov);
    }
  }
  return Array.from(map.values());
});

const liveNetWorthInCents = computed<number | undefined>(() => {
  if (props.assets.length === 0) return undefined;
  return calculateConsolidatedNetWorth({
    assets: props.assets,
    transactions: props.transactions || [],
    snapshots: effectiveSnapshots.value,
  }).netWorthTotalInCents;
});

const userWealth = computed(() =>
  deriveUserWealthHistory(
    effectiveSnapshots.value,
    props.careerRecords,
    props.transactions,
    new Date(),
    liveNetWorthInCents.value
  )
);

const emit = defineEmits<{
  (e: 'navigateToHome'): void;
  (e: 'refreshData'): void;
}>();

// Estado do Seletor Rentabilidade vs Patrimônio vs Histórico & Fluxo
const displayMode = ref<'rentabilidade' | 'patrimonio' | 'historico'>('rentabilidade');

// Estado do Benchmark selecionado (Padrão CDI)
const selectedBenchmark = ref<BenchmarkType>('cdi');

// Filtro único de período para toda a aba de Evolução
const selectedYear = ref<EvolutionPeriodOption>('2026');

// Filtro de ano para a tabela histórica completa
const ledgerYearFilter = ref<string>('2026');

// Modal educativo de cálculo da rentabilidade
const isCalculationModalOpen = ref(false);

// Estado do Modal de Edição de Card Mensal (Histórico & Fluxo)
const editingRow = ref<WealthHistoryEntry | null>(null);
const editInitialInput = ref('0,00');
const editFinalInput = ref('0,00');
const editIncomeInput = ref('0,00');
const editExpensesInput = ref('0,00');
const isSavingSnapshot = ref(false);

function centsToInputStr(cents: number): string {
  const absVal = Math.abs(Math.round(cents)) / 100;
  return absVal.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function openEditMonthModal(row: WealthHistoryEntry) {
  editingRow.value = row;
  editInitialInput.value = centsToInputStr(row.initialNetWorthInCents);
  editFinalInput.value = centsToInputStr(row.finalNetWorthInCents);
  editIncomeInput.value = centsToInputStr(row.incomeInCents);
  editExpensesInput.value = centsToInputStr(row.expensesInCents);
}

function closeEditMonthModal() {
  editingRow.value = null;
}

function handleRecalculateAutoMonth() {
  if (!editingRow.value) return;
  const ym = editingRow.value.yearMonth;
  const idx = userWealth.value.series.findIndex((s) => s.yearMonth === ym);
  const prevFinal =
    idx > 0
      ? userWealth.value.series[idx - 1].finalNetWorthInCents
      : editingRow.value.initialNetWorthInCents;

  const auto = computeAutoMonthlyClosing(ym, prevFinal, props.transactions || []);
  editInitialInput.value = centsToInputStr(auto.initialNetWorthInCents);
  editIncomeInput.value = centsToInputStr(auto.incomeInCents);
  editExpensesInput.value = centsToInputStr(auto.expensesInCents);
  editFinalInput.value = centsToInputStr(auto.finalNetWorthInCents);
}

const editPreviewMetrics = computed(() => {
  const initCents = parseBrlToCents(editInitialInput.value);
  const finalCents = parseBrlToCents(editFinalInput.value);
  const profitCents = finalCents - initCents;
  const returnPct =
    initCents > 0 ? Number((((finalCents / initCents) - 1) * 100).toFixed(2)) : 0;
  return {
    profitCents,
    returnPct,
  };
});

async function handleSaveEditedMonth() {
  if (!editingRow.value || isSavingSnapshot.value) return;
  isSavingSnapshot.value = true;
  try {
    const ym = editingRow.value.yearMonth;
    const initialCents = parseBrlToCents(editInitialInput.value);
    const finalCents = parseBrlToCents(editFinalInput.value);
    const incomeCents = parseBrlToCents(editIncomeInput.value);
    const expensesCents = parseBrlToCents(editExpensesInput.value);
    const savingsRate =
      incomeCents > 0
        ? Number((((incomeCents - expensesCents) / incomeCents) * 100).toFixed(1))
        : 0;

    const existing = props.snapshots?.find((s) => s.yearMonth === ym);
    const updatedSnapshot: MonthlySnapshot = {
      yearMonth: ym,
      incomeRealizedInCents: incomeCents,
      expensesRealizedInCents: expensesCents,
      savingsRatePercent: savingsRate,
      installmentsCommitmentInCents: existing?.installmentsCommitmentInCents ?? 0,
      portfolioTotalValueInCents: finalCents,
      accountsBalanceInCents: incomeCents,
      netWorthTotalInCents: finalCents,
      initialNetWorthInCents: initialCents,
      isManualOverride: true,
      updatedAt: new Date().toISOString(),
    };

    localSnapshotOverrides.value = {
      ...localSnapshotOverrides.value,
      [ym]: updatedSnapshot,
    };

    await db.snapshots.put(updatedSnapshot);
    try {
      await cloudSyncService.upsertSnapshots([updatedSnapshot]);
    } catch {
      // Mantém persistência local mesmo se offline
    }

    emit('refreshData');
    editingRow.value = null;
  } finally {
    isSavingSnapshot.value = false;
  }
}

function formatFirstDayOfYm(ym: string): string {
  const [y, m] = ym.split('-');
  return `01/${m}/${y}`;
}

function formatLastDayOfYm(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  const y = Number.parseInt(yStr || '2026', 10);
  const m = Number.parseInt(mStr || '12', 10);
  const lastDay = new Date(y, m, 0).getDate();
  return `${String(lastDay).padStart(2, '0')}/${mStr}/${yStr}`;
}

const currentBenchmark = computed(() => getBenchmark(selectedBenchmark.value));

const availableLedgerYears = computed<string[]>(() => {
  const yearsSet = new Set<string>(userWealth.value.series.map((r) => r.year));
  const sortedYears = Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
  return ['ALL', ...sortedYears];
});

const historyStartYear = computed(() =>
  userWealth.value.summary.startYearMonth !== '-'
    ? userWealth.value.summary.startYearMonth.slice(0, 4)
    : '2020'
);

const historyEndYear = computed(() =>
  userWealth.value.summary.endYearMonth !== '-'
    ? userWealth.value.summary.endYearMonth.slice(0, 4)
    : '2026'
);

const filteredLedgerRows = computed(() => {
  const rows =
    ledgerYearFilter.value === 'ALL'
      ? userWealth.value.series
      : userWealth.value.series.filter((r) => r.year === ledgerYearFilter.value);
  return [...rows].reverse();
});

// Configurações dinâmicas por período selecionado
const periodConfig = computed(() => {
  const isSinceStart = selectedYear.value === 'since_2020' || selectedYear.value === 'all';
  const useRealSnapshotsSeries =
    userWealth.value.hasHistory &&
    (props.snapshots !== undefined ||
      isSinceStart ||
      selectedYear.value === '2024' ||
      selectedYear.value === '2023' ||
      selectedYear.value === '2022' ||
      selectedYear.value === '2021' ||
      selectedYear.value === '2020');

  if (useRealSnapshotsSeries) {
    const filterKey = isSinceStart
      ? 'ALL'
      : selectedYear.value === '12m'
        ? '12M'
        : selectedYear.value === 'ytd'
          ? '2026'
          : (selectedYear.value as any);
    const slice = sliceWealthHistory(userWealth.value.series, filterKey);
    const lastVal = slice[slice.length - 1]?.finalNetWorthInCents || 1;
    const firstVal = slice[0]?.initialNetWorthInCents || 1;
    const annualInfo = userWealth.value.annualReturns.find(
      (a) => a.year === (selectedYear.value === 'ytd' ? '2026' : selectedYear.value)
    );
    const hasAutoMonths = slice.some((item) => item.isAutoGenerated);
    const autoNetFlowCents = slice
      .filter((item) => item.isAutoGenerated)
      .reduce((acc, item) => acc + (item.incomeInCents - item.expensesInCents), 0);

    const exactProfitCents = isSinceStart
      ? userWealth.value.summary.accumulatedProfitInCents
      : hasAutoMonths
        ? lastVal - firstVal - autoNetFlowCents
        : lastVal - firstVal;

    const profitPct = isSinceStart
      ? userWealth.value.summary.totalProfitabilityPct
      : hasAutoMonths
        ? Number(
            (
              (exactProfitCents /
                Math.max(1, firstVal + Math.round(autoNetFlowCents * 0.5))) *
              100
            ).toFixed(2)
          )
        : annualInfo?.returnPct ?? Number((((lastVal - firstVal) / firstVal) * 100).toFixed(2));
    const exactCostCents = isSinceStart
      ? userWealth.value.summary.investedCapitalInCents
      : firstVal;
    const totalMovements = slice.reduce(
      (acc, item) => acc + (item.incomeInCents - item.expensesInCents),
      0
    );

    const firstSliceItem = slice[0];
    const lastSliceItem = slice[slice.length - 1];
    const dynamicDateRangeLabel = isSinceStart
      ? firstSliceItem && lastSliceItem
        ? `De ${formatFirstDayOfYm(firstSliceItem.yearMonth)} Até ${formatLastDayOfYm(lastSliceItem.yearMonth)}`
        : 'De 01/07/2020 Até 31/10/2026'
      : selectedYear.value === '12m'
        ? firstSliceItem && lastSliceItem
          ? `Últimos ${slice.length} Meses (${firstSliceItem.shortLabel} a ${lastSliceItem.shortLabel})`
          : 'Últimos 12 Meses'
        : selectedYear.value === '2026' || selectedYear.value === 'ytd'
          ? firstSliceItem && lastSliceItem
            ? `De ${formatFirstDayOfYm(firstSliceItem.yearMonth)} Até ${formatLastDayOfYm(lastSliceItem.yearMonth)}`
            : 'De 01/01/2026 Até 31/12/2026'
          : `De 01/01/${selectedYear.value} Até 31/12/${selectedYear.value}`;

    return {
      dateRangeLabel: dynamicDateRangeLabel,
      profitMultiplier: 1.0,
      profitPct,
      exactCurrentTotal: lastVal,
      exactCostTotal: exactCostCents,
      exactProfitInCents: exactProfitCents,
      bmMultiplier: Math.max(0.8, slice.length / 12),
      initialFactor: firstVal / lastVal,
      movementsCents: totalMovements,
      irCents: -1250,
      volatility: '21,40%',
      months: slice.map((item, idx) => ({
        label: item.shortLabel,
        short: item.monthInitial,
        name: item.fullName,
        factorNw: Number((item.finalNetWorthInCents / lastVal).toFixed(4)),
        factorBm: Number(((idx + 1) / slice.length).toFixed(4)),
        returnPct: item.monthlyReturnPct,
        returnCents: item.monthlyProfitInCents,
        hasData: true,
      })),
    };
  }

  switch (selectedYear.value) {
    case '2025':
      return {
        dateRangeLabel: 'De 01/01/2025 Até 31/12/2025',
        profitMultiplier: 1.42,
        profitPct: 14.80,
        bmMultiplier: 1.25,
        initialFactor: 0.78,
        movementsCents: 1850000,
        irCents: -1420,
        volatility: '18,40%',
        months: [
          { label: 'Jan/25', short: 'J', name: 'Janeiro/25', factorNw: 0.79, factorBm: 0.85, returnPct: 1.8, returnCents: 32000, hasData: true },
          { label: 'Fev/25', short: 'F', name: 'Fevereiro/25', factorNw: 0.81, factorBm: 0.86, returnPct: 2.1, returnCents: 38500, hasData: true },
          { label: 'Mar/25', short: 'M', name: 'Março/25', factorNw: 0.80, factorBm: 0.88, returnPct: -1.2, returnCents: -21000, hasData: true },
          { label: 'Abr/25', short: 'A', name: 'Abril/25', factorNw: 0.83, factorBm: 0.89, returnPct: 3.4, returnCents: 61000, hasData: true },
          { label: 'Mai/25', short: 'M', name: 'Maio/25', factorNw: 0.86, factorBm: 0.91, returnPct: 2.9, returnCents: 54000, hasData: true },
          { label: 'Jun/25', short: 'J', name: 'Junho/25', factorNw: 0.85, factorBm: 0.92, returnPct: -0.8, returnCents: -15000, hasData: true },
          { label: 'Jul/25', short: 'J', name: 'Julho/25', factorNw: 0.89, factorBm: 0.94, returnPct: 4.2, returnCents: 79000, hasData: true },
          { label: 'Ago/25', short: 'A', name: 'Agosto/25', factorNw: 0.92, factorBm: 0.95, returnPct: 3.1, returnCents: 62000, hasData: true },
          { label: 'Set/25', short: 'S', name: 'Setembro/25', factorNw: 0.91, factorBm: 0.97, returnPct: -1.4, returnCents: -28000, hasData: true },
          { label: 'Out/25', short: 'O', name: 'Outubro/25', factorNw: 0.95, factorBm: 0.98, returnPct: 3.8, returnCents: 74000, hasData: true },
          { label: 'Nov/25', short: 'N', name: 'Novembro/25', factorNw: 0.98, factorBm: 0.99, returnPct: 2.6, returnCents: 51000, hasData: true },
          { label: 'Dez/25', short: 'D', name: 'Dezembro/25', factorNw: 1.0, factorBm: 1.0, returnPct: 1.9, returnCents: 39000, hasData: true },
        ],
      };
    case '12m':
      return {
        dateRangeLabel: 'Últimos 12 Meses (Nov/25 a Out/26)',
        profitMultiplier: 1.28,
        profitPct: 12.65,
        bmMultiplier: 1.15,
        initialFactor: 0.84,
        movementsCents: 640000,
        irCents: -890,
        volatility: '20,15%',
        months: [
          { label: 'Nov/25', short: 'N', name: 'Novembro/25', factorNw: 0.84, factorBm: 0.86, returnPct: 2.6, returnCents: 51000, hasData: true },
          { label: 'Dez/25', short: 'D', name: 'Dezembro/25', factorNw: 0.86, factorBm: 0.87, returnPct: 1.9, returnCents: 39000, hasData: true },
          { label: 'Jan/26', short: 'J', name: 'Janeiro/26', factorNw: 0.82, factorBm: 0.88, returnPct: -4.1, returnCents: -82000, hasData: true },
          { label: 'Fev/26', short: 'F', name: 'Fevereiro/26', factorNw: 0.78, factorBm: 0.89, returnPct: -5.2, returnCents: -98000, hasData: true },
          { label: 'Mar/26', short: 'M', name: 'Março/26', factorNw: 0.81, factorBm: 0.91, returnPct: -2.3, returnCents: -45000, hasData: true },
          { label: 'Abr/26', short: 'A', name: 'Abril/26', factorNw: 0.89, factorBm: 0.93, returnPct: 2.8, returnCents: 58000, hasData: true },
          { label: 'Mai/26', short: 'M', name: 'Maio/26', factorNw: 0.96, factorBm: 0.95, returnPct: 12.07, returnCents: 245000, hasData: true },
          { label: 'Jun/26', short: 'J', name: 'Junho/26', factorNw: 0.92, factorBm: 0.97, returnPct: -3.8, returnCents: -76000, hasData: true },
          { label: 'Jul/26', short: 'J', name: 'Julho/26', factorNw: 0.98, factorBm: 0.98, returnPct: 4.5, returnCents: 94000, hasData: true },
          { label: 'Ago/26', short: 'A', name: 'Agosto/26', factorNw: 0.95, factorBm: 0.99, returnPct: 3.9, returnCents: 82000, hasData: true },
          { label: 'Set/26', short: 'S', name: 'Setembro/26', factorNw: 0.99, factorBm: 0.995, returnPct: 3.2, returnCents: 69000, hasData: true },
          { label: 'Out/26', short: 'O', name: 'Outubro/26', factorNw: 1.0, factorBm: 1.0, returnPct: -1.9, returnCents: -41000, hasData: true },
        ],
      };
    case 'all':
      return {
        dateRangeLabel: 'Todo o Histórico (2024 a Out/2026)',
        profitMultiplier: 2.15,
        profitPct: 28.40,
        bmMultiplier: 1.85,
        initialFactor: 0.62,
        movementsCents: 4250000,
        irCents: -3450,
        volatility: '19,80%',
        months: [
          { label: 'Jan/25', short: 'J', name: 'Janeiro/25', factorNw: 0.68, factorBm: 0.72, returnPct: 2.4, returnCents: 48000, hasData: true },
          { label: 'Mar/25', short: 'M', name: 'Março/25', factorNw: 0.72, factorBm: 0.76, returnPct: 3.1, returnCents: 64000, hasData: true },
          { label: 'Mai/25', short: 'M', name: 'Maio/25', factorNw: 0.76, factorBm: 0.80, returnPct: 4.2, returnCents: 89000, hasData: true },
          { label: 'Jul/25', short: 'J', name: 'Julho/25', factorNw: 0.80, factorBm: 0.84, returnPct: 3.8, returnCents: 81000, hasData: true },
          { label: 'Set/25', short: 'S', name: 'Setembro/25', factorNw: 0.83, factorBm: 0.87, returnPct: -1.4, returnCents: -28000, hasData: true },
          { label: 'Nov/25', short: 'N', name: 'Novembro/25', factorNw: 0.87, factorBm: 0.90, returnPct: 5.1, returnCents: 112000, hasData: true },
          { label: 'Jan/26', short: 'J', name: 'Janeiro/26', factorNw: 0.84, factorBm: 0.92, returnPct: -4.1, returnCents: -82000, hasData: true },
          { label: 'Mar/26', short: 'M', name: 'Março/26', factorNw: 0.86, factorBm: 0.94, returnPct: 2.8, returnCents: 58000, hasData: true },
          { label: 'Mai/26', short: 'M', name: 'Maio/26', factorNw: 0.95, factorBm: 0.96, returnPct: 12.07, returnCents: 245000, hasData: true },
          { label: 'Jul/26', short: 'J', name: 'Julho/26', factorNw: 0.97, factorBm: 0.98, returnPct: 4.5, returnCents: 94000, hasData: true },
          { label: 'Set/26', short: 'S', name: 'Setembro/26', factorNw: 0.99, factorBm: 0.99, returnPct: 3.2, returnCents: 69000, hasData: true },
          { label: 'Out/26', short: 'O', name: 'Outubro/26', factorNw: 1.0, factorBm: 1.0, returnPct: 1.6, returnCents: 35000, hasData: true },
        ],
      };
    case 'ytd':
    case '2026':
    default:
      return {
        dateRangeLabel: 'De 01/01/2026 Até 09/10/2026',
        profitMultiplier: 1.0,
        profitPct: 9.35,
        bmMultiplier: 1.0,
        initialFactor: 1.477,
        movementsCents: -1192211,
        irCents: -567,
        volatility: '23,01%',
        months: [
          { label: 'Jan/26', short: 'J', name: 'Janeiro/26', factorNw: 0.82, factorBm: 0.88, returnPct: -4.1, returnCents: -92000, hasData: true },
          { label: 'Fev/26', short: 'F', name: 'Fevereiro/26', factorNw: 0.76, factorBm: 0.89, returnPct: -6.54, returnCents: -145000, hasData: true },
          { label: 'Mar/26', short: 'M', name: 'Março/26', factorNw: 0.81, factorBm: 0.91, returnPct: -2.3, returnCents: -51000, hasData: true },
          { label: 'Abr/26', short: 'A', name: 'Abril/26', factorNw: 0.89, factorBm: 0.93, returnPct: 2.8, returnCents: 63000, hasData: true },
          { label: 'Mai/26', short: 'M', name: 'Maio/26', factorNw: 0.96, factorBm: 0.95, returnPct: 12.07, returnCents: 271000, hasData: true },
          { label: 'Jun/26', short: 'J', name: 'Junho/26', factorNw: 0.92, factorBm: 0.97, returnPct: -3.8, returnCents: -85000, hasData: true },
          { label: 'Jul/26', short: 'J', name: 'Julho/26', factorNw: 0.98, factorBm: 0.98, returnPct: 4.5, returnCents: 101000, hasData: true },
          { label: 'Ago/26', short: 'A', name: 'Agosto/26', factorNw: 0.95, factorBm: 0.99, returnPct: 3.9, returnCents: 88000, hasData: true },
          { label: 'Set/26', short: 'S', name: 'Setembro/26', factorNw: 0.99, factorBm: 0.995, returnPct: 3.2, returnCents: 72000, hasData: true },
          { label: 'Out/26', short: 'O', name: 'Outubro/26', factorNw: 1.0, factorBm: 1.0, returnPct: -1.9, returnCents: -42000, hasData: true },
          { label: 'Nov/26', short: 'N', name: 'Novembro/26', factorNw: 1.0, factorBm: 1.0, returnPct: 0.0, returnCents: 0, hasData: false },
          { label: 'Dez/26', short: 'D', name: 'Dezembro/26', factorNw: 1.0, factorBm: 1.0, returnPct: 0.0, returnCents: 0, hasData: false },
        ],
      };
  }
});

// Estado de seleção/hover das coordenadas do gráfico de montanha
const hoveredIdx = ref<number | null>(null);
const pinnedIdx = ref<number | null>(null);
const selectedBarIdx = ref<number | null>(4); // Maio pré-selecionado para exibir valor imediatamente

// Coordenadas para o Gráfico de Montanha
const width = 640;
const height = 220;
const paddingLeft = 20;
const paddingRight = 20;
const paddingTop = 14;
const paddingBottom = 26;

const plotWidth = width - paddingLeft - paddingRight;
const plotHeight = height - paddingTop - paddingBottom;

const baseTotals = computed(() => {
  const cfg = periodConfig.value as typeof periodConfig.value & {
    exactCurrentTotal?: number;
    exactCostTotal?: number;
    exactProfitInCents?: number;
  };
  const currentTotal =
    cfg.exactCurrentTotal !== undefined
      ? cfg.exactCurrentTotal
      : props.assets.length > 0
        ? props.assets.reduce((sum, a) => sum + a.totalQuantity * a.currentPriceInCents, 0)
        : props.totalInvestedInCents;

  const costTotal =
    cfg.exactCostTotal !== undefined
      ? cfg.exactCostTotal
      : props.assets.length > 0
        ? props.assets.reduce((sum, a) => sum + a.totalQuantity * a.averagePriceInCents, 0)
        : Math.round(currentTotal / 1.0935);

  const baseProfit = currentTotal - costTotal > 0 ? currentTotal - costTotal : 117256;
  const fullProfitInCents =
    cfg.exactProfitInCents !== undefined
      ? cfg.exactProfitInCents
      : Math.round(baseProfit * cfg.profitMultiplier);
  const fullBmReturn = Number(
    (currentBenchmark.value.defaultPeriodReturn * cfg.bmMultiplier).toFixed(2)
  );

  return {
    currentTotal,
    costTotal,
    fullProfitInCents,
    fullBmReturn,
  };
});

// Pontos históricos com curva estilizada (Montanha) reativos ao período e modo
const timelinePoints = computed(() => {
  const cfg = periodConfig.value;
  const months = cfg.months.filter((m) => m.hasData);
  const { currentTotal, fullProfitInCents, fullBmReturn } = baseTotals.value;
  const isRent = displayMode.value === 'rentabilidade';

  return months.map((m, idx) => {
    const isLast = idx === months.length - 1;
    const netWorthInCents = isLast ? currentTotal : Math.round(currentTotal * m.factorNw);
    const profitInCents = isLast
      ? fullProfitInCents
      : Math.round(fullProfitInCents * m.factorNw);
    const profitPercent = isLast
      ? cfg.profitPct
      : Number((cfg.profitPct * m.factorNw).toFixed(2));
    const benchmarkReturn = isLast
      ? fullBmReturn
      : Number((fullBmReturn * m.factorBm).toFixed(2));
    const bmProfitInCents =
      cfg.profitPct !== 0
        ? Math.round(fullProfitInCents * (benchmarkReturn / cfg.profitPct))
        : Math.round(currentTotal * (benchmarkReturn / 100));
    const benchmarkInCents = Math.max(0, netWorthInCents - profitInCents + bmProfitInCents);
    const pctOfBenchmark = calculatePercentOfBenchmark(profitPercent, benchmarkReturn);

    const nwVal = isRent ? profitPercent : netWorthInCents;
    const bmVal = isRent ? benchmarkReturn : benchmarkInCents;

    return {
      idx,
      date: m.label,
      name: m.name,
      short: m.short,
      factorNw: m.factorNw,
      factorBm: m.factorBm,
      monthReturnPct: m.returnPct,
      monthReturnCents: m.returnCents,
      netWorthInCents,
      profitInCents,
      profitPercent,
      benchmarkReturn,
      benchmarkInCents,
      pctOfBenchmark,
      nwVal,
      bmVal,
    };
  });
});

const coords = computed(() => {
  if (timelinePoints.value.length === 0) return [];
  const allNw = timelinePoints.value.map((p) => p.nwVal);
  const allBm = timelinePoints.value.map((p) => p.bmVal);
  const minVal = Math.min(...allNw, ...allBm) * 0.95;
  const maxVal = Math.max(...allNw, ...allBm) * 1.05 || 1;
  const range = maxVal - minVal || 1;

  return timelinePoints.value.map((p, idx) => {
    const x = paddingLeft + (idx / (timelinePoints.value.length - 1 || 1)) * plotWidth;
    const yNw = paddingTop + plotHeight - ((p.nwVal - minVal) / range) * plotHeight;
    const yBm = paddingTop + plotHeight - ((p.bmVal - minVal) / range) * plotHeight;
    return {
      x,
      yNw,
      yBm,
      ...p,
    };
  });
});

const isCustomPointActive = computed(() => {
  return hoveredIdx.value !== null || pinnedIdx.value !== null;
});

const activePointIdx = computed(() => {
  const len = coords.value.length;
  if (len === 0) return 0;
  if (hoveredIdx.value !== null && hoveredIdx.value >= 0 && hoveredIdx.value < len) {
    return hoveredIdx.value;
  }
  if (pinnedIdx.value !== null && pinnedIdx.value >= 0 && pinnedIdx.value < len) {
    return pinnedIdx.value;
  }
  return len - 1;
});

const activePoint = computed(() => {
  return coords.value[activePointIdx.value] || null;
});

// Métricas de Rendimento, Patrimônio, Detalhes e Estatísticas 100% reativas ao ponto selecionado
const portfolioValues = computed(() => {
  const cfg = periodConfig.value;
  const { currentTotal, fullProfitInCents, fullBmReturn } = baseTotals.value;
  const allActiveMonths = cfg.months.filter((m) => m.hasData);
  const ptIdx = activePointIdx.value;
  const pt = timelinePoints.value[ptIdx];
  const isLastPoint = ptIdx >= allActiveMonths.length - 1;

  const selectedCurrentTotal = pt ? pt.netWorthInCents : currentTotal;
  const profitInCents = pt ? pt.profitInCents : fullProfitInCents;
  const profitPercent = pt ? pt.profitPercent : cfg.profitPct;
  const bmReturn = pt ? pt.benchmarkReturn : fullBmReturn;
  const pctOfBenchmark = pt
    ? pt.pctOfBenchmark
    : calculatePercentOfBenchmark(profitPercent, bmReturn);

  const activeMonthsSlice = allActiveMonths.slice(0, ptIdx + 1);
  const progressRatio =
    allActiveMonths.length > 0 ? activeMonthsSlice.length / allActiveMonths.length : 1;

  const posMonths = activeMonthsSlice.filter((m) => m.returnPct >= 0).length;
  const negMonths = activeMonthsSlice.filter((m) => m.returnPct < 0).length;
  const maxMonthReturn = activeMonthsSlice.length
    ? Math.max(...activeMonthsSlice.map((m) => m.returnPct))
    : 0;
  const minMonthReturn = activeMonthsSlice.length
    ? Math.min(...activeMonthsSlice.map((m) => m.returnPct))
    : 0;
  const avgMonthlyBm = bmReturn / Math.max(1, activeMonthsSlice.length);
  const monthsAboveBm = activeMonthsSlice.filter((m) => m.returnPct >= avgMonthlyBm).length;
  const monthsBelowBm = activeMonthsSlice.length - monthsAboveBm;

  const baseVolNum = parseFloat(cfg.volatility.replace(',', '.')) || 20;
  const dynamicVolatility = isLastPoint
    ? cfg.volatility
    : `${(baseVolNum * (pt ? pt.factorNw : 1)).toFixed(2).replace('.', ',')}%`;

  const datePrefix = cfg.dateRangeLabel.includes(' Até ')
    ? cfg.dateRangeLabel.split(' Até ')[0]
    : cfg.dateRangeLabel;
  const activeDateRangeLabel =
    !isCustomPointActive.value && isLastPoint
      ? cfg.dateRangeLabel
      : `${datePrefix} Até ${pt ? pt.name : ''}`;

  const headerDateLabel =
    !isCustomPointActive.value && isLastPoint
      ? cfg.dateRangeLabel
      : `${datePrefix} a ${pt ? pt.date : ''}`;

  return {
    dateRangeLabel: activeDateRangeLabel,
    headerDateLabel,
    currentTotal: selectedCurrentTotal,
    profitInCents,
    profitPercent,
    benchmarkReturn: bmReturn,
    pctOfBenchmark,
    initialNetWorth: Math.round(currentTotal * cfg.initialFactor),
    movementsInCents: isLastPoint
      ? cfg.movementsCents
      : Math.round(cfg.movementsCents * progressRatio),
    variationInCents: profitInCents,
    irPaidInCents: isLastPoint ? cfg.irCents : Math.round(cfg.irCents * progressRatio),
    finalNetWorth: selectedCurrentTotal,
    liquidIrPercentOfBenchmark: Number((pctOfBenchmark * 0.997).toFixed(2)),
    posMonths,
    negMonths,
    maxMonthReturn,
    minMonthReturn: Math.abs(minMonthReturn),
    monthsAboveBm,
    monthsBelowBm,
    volatility: dynamicVolatility,
  };
});

function handlePointHover(idx: number) {
  hoveredIdx.value = idx;
  selectedBarIdx.value = idx;
}

function handlePointClick(idx: number) {
  if (pinnedIdx.value === idx) {
    pinnedIdx.value = null;
  } else {
    pinnedIdx.value = idx;
  }
  hoveredIdx.value = idx;
  selectedBarIdx.value = idx;
}

function handleSvgPointerMove(e: TouchEvent | MouseEvent) {
  const svg = e.currentTarget as SVGSVGElement | null;
  if (!svg || coords.value.length === 0) return;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0) return;

  let clientX: number | undefined;
  if ('touches' in e) {
    const touch = e.touches[0] || e.changedTouches[0];
    clientX = touch?.clientX;
  } else {
    clientX = e.clientX;
  }
  if (clientX === undefined) return;

  const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const idx = Math.round(relX * (coords.value.length - 1));
  hoveredIdx.value = idx;
  if ('touches' in e) {
    pinnedIdx.value = idx;
  }
  selectedBarIdx.value = idx;
}

// Caminho da linha de montanha (Crista)
const mountainCrestPath = computed(() => {
  return coords.value.reduce(
    (acc, pt, idx) => `${acc} ${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)},${pt.yNw.toFixed(1)}`,
    ''
  );
});

// Caminho da área de montanha (Preenchimento com degradê)
const mountainAreaPath = computed(() => {
  if (coords.value.length === 0) return '';
  const first = coords.value[0];
  const last = coords.value[coords.value.length - 1];
  const baseline = paddingTop + plotHeight;
  return `${mountainCrestPath.value} L ${last.x.toFixed(1)},${baseline.toFixed(1)} L ${first.x.toFixed(1)},${baseline.toFixed(1)} Z`;
});

// Caminho da linha tracejada do Benchmark
const benchmarkLinePath = computed(() => {
  return coords.value.reduce(
    (acc, pt, idx) => `${acc} ${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)},${pt.yBm.toFixed(1)}`,
    ''
  );
});

// Dados dos 12 meses para o Gráfico de Barras Positivas / Negativas (Evolução)
const monthlyBars = computed(() => {
  return periodConfig.value.months.map((m) => ({
    month: m.short,
    name: m.name,
    returnPct: m.returnPct,
    returnCents: m.returnCents,
    isPositive: m.returnPct >= 0,
    hasData: m.hasData,
  }));
});

const activeBar = computed(() => {
  if (selectedBarIdx.value !== null && monthlyBars.value[selectedBarIdx.value]) {
    return monthlyBars.value[selectedBarIdx.value];
  }
  const withData = monthlyBars.value.filter((b) => b.hasData);
  return withData[withData.length - 1] || monthlyBars.value[0];
});

const selectedMonthData = computed(() => {
  const cfg = periodConfig.value;
  const idx = selectedBarIdx.value !== null ? selectedBarIdx.value : activePointIdx.value;
  const month = cfg.months[idx];
  return {
    idx,
    month,
    hasData: month?.hasData ?? false,
  };
});

// Detalhes da evolução reativos ao mês selecionado no gráfico de barras
const evolutionDetails = computed(() => {
  const cfg = periodConfig.value;
  const { currentTotal } = baseTotals.value;
  const { idx, month, hasData } = selectedMonthData.value;

  if (!month || !hasData) {
    return {
      monthName: month?.name || '',
      initialNetWorth: currentTotal,
      movementsInCents: 0,
      variationInCents: 0,
      irPaidInCents: 0,
      finalNetWorth: currentTotal,
      profitPercent: 0,
      pctOfBenchmark: 0,
      liquidIrPercentOfBenchmark: 0,
    };
  }

  const allActiveMonths = cfg.months.filter((m) => m.hasData);
  const isLast = idx === allActiveMonths.length - 1;
  const finalNetWorth = isLast ? currentTotal : Math.round(currentTotal * month.factorNw);

  const variationInCents = month.returnCents;
  const profitPercent = month.returnPct;

  let initialNetWorth: number;
  if (idx === 0) {
    initialNetWorth = Math.round(finalNetWorth - variationInCents);
  } else {
    const prevMonth = cfg.months[idx - 1];
    initialNetWorth = prevMonth && prevMonth.hasData
      ? Math.round(currentTotal * prevMonth.factorNw)
      : Math.round(finalNetWorth - variationInCents);
  }

  const irPaidInCents = profitPercent > 0
    ? Math.round(cfg.irCents / (allActiveMonths.length || 1))
    : 0;

  const movementsInCents = finalNetWorth - initialNetWorth - variationInCents - irPaidInCents;

  const monthlyBm = Number((currentBenchmark.value.defaultPeriodReturn / (allActiveMonths.length || 1)).toFixed(2));
  const pctOfBenchmark = calculatePercentOfBenchmark(profitPercent, monthlyBm);
  const liquidIrPercentOfBenchmark = Number((pctOfBenchmark * 0.997).toFixed(2));

  return {
    monthName: month.name,
    initialNetWorth,
    movementsInCents,
    variationInCents,
    irPaidInCents,
    finalNetWorth,
    profitPercent,
    pctOfBenchmark,
    liquidIrPercentOfBenchmark,
  };
});

function handleBarClick(idx: number) {
  selectedBarIdx.value = idx;
  if (idx >= 0 && idx < coords.value.length) {
    pinnedIdx.value = idx;
    hoveredIdx.value = idx;
  }
}

function handleBarHover(idx: number) {
  selectedBarIdx.value = idx;
}
</script>

<template>
  <div data-testid="xp-evolution-tab" class="space-y-6 text-white select-none">
    <!-- CABEÇALHO SUPERIOR COM TOGGLE: RENTABILIDADE / PATRIMÔNIO -->
    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h2 class="text-base sm:text-lg font-bold tracking-tight text-white flex items-center gap-2">
            <span>Rentabilidade e evolução patrimonial</span>
          </h2>
        </div>

        <button
          type="button"
          data-testid="btn-evolution-goto-home"
          class="px-3 py-1.5 rounded-xl bg-surface hover:bg-surface-hover border border-border-subtle text-xs font-bold text-accent-yellow flex items-center gap-1.5 transition cursor-pointer"
          @click="emit('navigateToHome')"
        >
          <span>←</span>
          <span>Balanço Patrimonial & Net Worth</span>
        </button>
      </div>

      <!-- Segmented Control Estilo XP: [ Rentabilidade ] [ Patrimônio ] [ Histórico & Fluxo ] -->
      <div class="flex p-1 bg-[#18181B] rounded-2xl border border-border-subtle w-full">
        <button
          type="button"
          data-testid="tab-mode-rentabilidade"
          class="flex-1 px-3 sm:px-5 py-2 text-xs font-bold rounded-xl transition cursor-pointer text-center"
          :class="
            displayMode === 'rentabilidade'
              ? 'bg-white text-black shadow-md font-extrabold'
              : 'text-[#A1A1AA] hover:text-white'
          "
          @click="displayMode = 'rentabilidade'"
        >
          Rentabilidade
        </button>
        <button
          type="button"
          data-testid="tab-mode-patrimonio"
          class="flex-1 px-3 sm:px-5 py-2 text-xs font-bold rounded-xl transition cursor-pointer text-center"
          :class="
            displayMode === 'patrimonio'
              ? 'bg-white text-black shadow-md font-extrabold'
              : 'text-[#A1A1AA] hover:text-white'
          "
          @click="displayMode = 'patrimonio'"
        >
          Patrimônio
        </button>
        <button
          v-if="userWealth.hasHistory"
          type="button"
          data-testid="tab-mode-historico"
          class="flex-1 px-3 sm:px-5 py-2 text-xs font-bold rounded-xl transition cursor-pointer text-center"
          :class="
            displayMode === 'historico'
              ? 'bg-accent-yellow text-black shadow-md font-extrabold'
              : 'text-[#A1A1AA] hover:text-white'
          "
          @click="displayMode = 'historico'"
        >
          Histórico & Fluxo
        </button>
      </div>
    </div>

    <template v-if="displayMode !== 'historico'">
      <!-- BLOCO RESUMO PRINCIPAL (VALOR + VARIAÇÃO + % DO BENCHMARK) -->
      <div class="space-y-3">
        <div class="text-[11px] sm:text-xs text-[#71717A] flex flex-wrap items-center justify-between gap-2 w-full min-w-0">
          <span class="break-words">
            {{ displayMode === 'rentabilidade' ? 'Rentabilidade' : 'Patrimônio' }} • {{ portfolioValues.headerDateLabel }}
          </span>
          <button
            v-if="pinnedIdx !== null"
            type="button"
            data-testid="btn-clear-evolution-point"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-surface-hover/90 hover:bg-[#3F3F46] text-[#A1A1AA] hover:text-white border border-border-subtle transition cursor-pointer whitespace-nowrap shrink-0 ml-auto"
            title="Voltar ao período atual"
            @click="
              pinnedIdx = null;
              hoveredIdx = null;
              selectedBarIdx = null;
            "
          >
            <span class="text-accent-yellow font-bold text-[9px]">✕</span>
            <span>Desmarcar</span>
          </button>
        </div>

        <div class="flex flex-wrap items-baseline gap-2.5">
          <span
            data-testid="evolution-header-primary-value"
            class="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-white"
          >
            {{
              isPrivacyActive
                ? 'R$ •••••'
                : displayMode === 'rentabilidade'
                ? formatCentsToBrl(portfolioValues.profitInCents)
                : formatCentsToBrl(portfolioValues.currentTotal)
            }}
          </span>

          <span
            data-testid="evolution-header-profit-pct"
            class="inline-flex items-center text-xs sm:text-sm font-bold font-mono"
            :class="portfolioValues.profitPercent >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
          >
            {{ portfolioValues.profitPercent >= 0 ? '↑' : '↓' }} {{ Math.abs(portfolioValues.profitPercent).toFixed(2).replace('.', ',') }}%
          </span>

          <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#27272A] border border-[#3F3F46] text-white">
            <span
              class="w-2 h-2 rounded-full shrink-0"
              :style="{ backgroundColor: currentBenchmark.color }"
            />
            <span>{{ portfolioValues.pctOfBenchmark.toFixed(2).replace('.', ',') }}% do {{ currentBenchmark.shortName }}</span>
          </span>
        </div>

        <!-- SELETORES MINIMALISTAS LADO A LADO: PERÍODO E BENCHMARK (Sem rótulos redundantes) -->
        <div class="grid grid-cols-2 gap-2 pt-1 w-full">
          <!-- Dropdown Ano / Período Minimalista -->
          <div class="relative flex items-center bg-[#18181B]/80 hover:bg-[#27272A]/80 border border-border-subtle/80 rounded-xl px-2.5 py-1.5 min-w-0 transition">
            <select
              v-model="selectedYear"
              data-testid="select-evolution-period"
              aria-label="Selecionar período"
              class="w-full bg-transparent text-[11px] sm:text-xs font-semibold text-[#E4E4E7] pr-5 appearance-none cursor-pointer focus:outline-none truncate"
              @change="
                hoveredIdx = null;
                pinnedIdx = null;
              "
            >
              <option value="2026" class="bg-[#18181B] text-white">2026 (No ano)</option>
              <option value="2025" class="bg-[#18181B] text-white">2025</option>
              <option value="2024" class="bg-[#18181B] text-white">2024</option>
              <option value="2023" class="bg-[#18181B] text-white">2023</option>
              <option value="2022" class="bg-[#18181B] text-white">2022</option>
              <option value="2021" class="bg-[#18181B] text-white">2021</option>
              <option value="2020" class="bg-[#18181B] text-white">2020</option>
              <option value="12m" class="bg-[#18181B] text-white">Últimos 12 meses</option>
              <option value="since_2020" class="bg-[#18181B] text-white">Desde o início (07/2020)</option>
            </select>
            <div class="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[#71717A]">
              <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </div>

          <!-- Dropdown Benchmark Minimalista -->
          <div class="relative flex items-center gap-1.5 bg-[#18181B]/80 hover:bg-[#27272A]/80 border border-border-subtle/80 rounded-xl px-2.5 py-1.5 min-w-0 transition">
            <span
              class="w-2 h-2 rounded-full shrink-0"
              :style="{ backgroundColor: currentBenchmark.color }"
            />
            <select
              v-model="selectedBenchmark"
              data-testid="select-evolution-benchmark"
              aria-label="Selecionar benchmark"
              class="w-full bg-transparent text-[11px] sm:text-xs font-semibold text-[#E4E4E7] pr-5 appearance-none cursor-pointer focus:outline-none truncate"
            >
              <option
                v-for="b in BENCHMARK_LIST"
                :key="b.id"
                :value="b.id"
                class="bg-[#18181B] text-white"
              >
                {{ b.name }}
              </option>
            </select>
            <div class="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[#71717A]">
              <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </div>
        </div>
      </div>

    <!-- GRÁFICO DE MONTANHA DO PATRIMÔNIO / RENDIMENTO + LINHA DE BENCHMARK -->
    <div class="relative w-full bg-[#09090B]/60 rounded-2xl border border-border-subtle p-3 overflow-hidden touch-pan-y space-y-2">
      <!-- Legenda no Topo do Gráfico: mês abreviado para caber em 1 linha; quebra linha apenas se não couber -->
      <div
        v-if="activePoint"
        data-testid="evolution-chart-floating-value"
        class="pointer-events-none flex flex-wrap items-center justify-between gap-x-1.5 sm:gap-x-2.5 gap-y-1 text-[9.5px] sm:text-[11px] tracking-tight font-mono bg-[#18181B]/40 backdrop-blur-md border border-white/10 rounded-xl px-2 sm:px-3 py-1.5 shadow-lg w-full min-w-0"
      >
        <span class="font-bold text-accent-yellow font-sans whitespace-nowrap shrink-0">
          📍 <span class="sm:hidden">{{ activePoint.date }}</span><span class="hidden sm:inline">{{ activePoint.name }}</span>
        </span>
        <span class="text-white font-extrabold whitespace-nowrap shrink-0">
          {{
            isPrivacyActive
              ? 'R$ •••••'
              : displayMode === 'rentabilidade'
              ? `${formatCentsToBrl(activePoint.profitInCents)} (${activePoint.profitPercent >= 0 ? '+' : ''}${activePoint.profitPercent.toFixed(2).replace('.', ',')}%)`
              : formatCentsToBrl(activePoint.netWorthInCents)
          }}
        </span>
        <span :style="{ color: currentBenchmark.color }" class="font-bold whitespace-nowrap shrink-0">
          {{ activePoint.pctOfBenchmark.toFixed(2).replace('.', ',') }}% do {{ currentBenchmark.shortName }} (<span class="hidden sm:inline">{{ currentBenchmark.shortName }}: </span>+{{ activePoint.benchmarkReturn.toFixed(2).replace('.', ',') }}%)
        </span>
      </div>

      <svg
        data-testid="xp-evolution-svg"
        class="w-full h-44 sm:h-52 overflow-visible"
        :viewBox="`0 0 ${width} ${height}`"
        preserveAspectRatio="none"
        @touchstart.passive="handleSvgPointerMove"
        @touchmove.passive="handleSvgPointerMove"
      >
        <defs>
          <!-- Gradiente da Montanha XP: Branca / Esmeralda desvanecendo para transparente -->
          <linearGradient id="xpMountainGradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#E4E4E7" stop-opacity="0.55" />
            <stop offset="40%" stop-color="#A1A1AA" stop-opacity="0.25" />
            <stop offset="85%" stop-color="#52525B" stop-opacity="0.08" />
            <stop offset="100%" stop-color="#18181B" stop-opacity="0.0" />
          </linearGradient>

          <filter id="xpMountainGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#FFFFFF" flood-opacity="0.3" />
          </filter>
        </defs>

        <!-- Grade Horizontal Sutil -->
        <line
          v-for="(pct, idx) in [0.2, 0.5, 0.8]"
          :key="idx"
          :x1="paddingLeft"
          :y1="paddingTop + plotHeight * pct"
          :x2="width - paddingRight"
          :y2="paddingTop + plotHeight * pct"
          stroke="#27272A"
          stroke-dasharray="3 3"
          stroke-width="0.8"
        />

        <!-- Área de Montanha -->
        <path
          v-if="mountainAreaPath"
          :d="mountainAreaPath"
          fill="url(#xpMountainGradient)"
        />

        <!-- Linha Tracejada do Benchmark Escolhido -->
        <path
          v-if="benchmarkLinePath"
          :d="benchmarkLinePath"
          fill="none"
          :stroke="currentBenchmark.color"
          stroke-width="1.8"
          :stroke-dasharray="currentBenchmark.lineDash"
          opacity="0.9"
        />

        <!-- Linha da Crista da Montanha (Sólida e Nítida) -->
        <path
          v-if="mountainCrestPath"
          :d="mountainCrestPath"
          fill="none"
          stroke="#FFFFFF"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
          filter="url(#xpMountainGlow)"
        />

        <!-- Pontos Interativos, Linha Guia Vertical e Eixo X -->
        <g v-for="(pt, idx) in coords" :key="idx">
          <!-- Linha vertical indicadora no ponto ativo -->
          <line
            v-if="activePointIdx === idx"
            data-testid="evolution-active-guide-line"
            :x1="pt.x"
            :y1="paddingTop"
            :x2="pt.x"
            :y2="paddingTop + plotHeight"
            stroke="#71717A"
            stroke-dasharray="3 3"
            stroke-width="1.2"
          />

          <!-- Ponto do Benchmark na coordenada ativa -->
          <circle
            v-if="activePointIdx === idx || idx === coords.length - 1"
            :cx="pt.x"
            :cy="pt.yBm"
            :r="activePointIdx === idx ? 5 : 3.5"
            :fill="currentBenchmark.color"
            stroke="#09090B"
            stroke-width="1.5"
          />

          <!-- Ponto da Crista da Montanha na coordenada ativa -->
          <circle
            v-if="activePointIdx === idx || idx === coords.length - 1"
            :cx="pt.x"
            :cy="pt.yNw"
            :r="activePointIdx === idx ? 6 : 4"
            fill="#FFFFFF"
            stroke="#09090B"
            stroke-width="1.5"
          />

          <!-- Rótulos do Eixo X (Adaptativos para 12 ou 76 meses, ancorados nas bordas para não cortar) -->
          <text
            v-if="(coords.length > 36 ? idx % 12 === 0 : idx % 2 === 0) || idx === coords.length - 1 || activePointIdx === idx"
            :x="pt.x"
            :y="height - 6"
            :text-anchor="idx === 0 ? 'start' : idx === coords.length - 1 ? 'end' : 'middle'"
            :fill="activePointIdx === idx ? '#FFFFFF' : '#71717A'"
            font-size="10"
            :font-weight="activePointIdx === idx ? 700 : 500"
            class="select-none"
          >
            {{ pt.date }}
          </text>

          <!-- Zona interativa de clique, toque e hover -->
          <rect
            :data-testid="`evolution-chart-point-${idx}`"
            :x="pt.x - plotWidth / (coords.length * 2)"
            :y="0"
            :width="plotWidth / coords.length"
            :height="height"
            fill="transparent"
            class="cursor-pointer"
            @mouseenter="handlePointHover(idx)"
            @mousemove="handlePointHover(idx)"
            @mouseleave="hoveredIdx = null"
            @click="handlePointClick(idx)"
            @touchstart.passive="handlePointClick(idx)"
          />
        </g>
      </svg>
    </div>

    <!-- Barra Informativa do Ponto Selecionado (Idêntica à aba Início + Indicador do Benchmark) -->
    <div
      v-if="activePoint"
      data-testid="evolution-point-info"
      class="flex flex-wrap items-center justify-between gap-3 text-xs bg-background/70 px-3.5 py-2.5 rounded-xl border border-border-subtle/60 text-[#A1A1AA]"
    >
      <div class="flex flex-wrap items-center gap-3">
        <span class="font-bold text-white whitespace-nowrap">
          📅 {{ activePoint.name }}
        </span>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[11px] sm:text-xs">
          <span class="whitespace-nowrap">
            Patrimônio:
            <strong class="text-white">
              {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(activePoint.netWorthInCents) }}
            </strong>
          </span>
          <span class="text-border-subtle hidden sm:inline">|</span>
          <span class="whitespace-nowrap">
            Rendimento:
            <strong :class="activePoint.profitInCents >= 0 ? 'text-finance-pos' : 'text-finance-neg'">
              {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(activePoint.profitInCents) }}
              ({{ activePoint.profitPercent >= 0 ? '+' : '' }}{{ activePoint.profitPercent.toFixed(2).replace('.', ',') }}%)
            </strong>
          </span>
          <span class="text-border-subtle hidden sm:inline">|</span>
          <span class="inline-flex flex-wrap items-center gap-1.5">
            <span
              class="w-2.5 h-2.5 rounded-full shrink-0"
              :style="{ backgroundColor: currentBenchmark.color }"
            />
            <strong class="font-bold text-white font-sans">
              {{ activePoint.pctOfBenchmark.toFixed(2).replace('.', ',') }}% do {{ currentBenchmark.shortName }}
            </strong>
            <span class="text-[#71717A] text-[10px] sm:text-[11px]" :style="{ color: currentBenchmark.color }">
              (Índice {{ currentBenchmark.shortName }}: ↑ {{ activePoint.benchmarkReturn.toFixed(2).replace('.', ',') }}%)
            </span>
          </span>
        </div>
      </div>
    </div>

    <!-- SEÇÃO: DETALHES DA RENTABILIDADE -->
    <div class="space-y-3 border-t border-border-subtle pt-5">
      <h3 class="text-sm font-bold text-white">Detalhes da rentabilidade</h3>

      <div class="space-y-2.5 text-xs">
        <div class="flex items-center justify-between py-1 border-b border-border-subtle/50">
          <span class="text-[#A1A1AA]">Rendimento</span>
          <span data-testid="details-profit-value" class="font-mono font-bold text-finance-pos">
            ↑ {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(portfolioValues.profitInCents) }}
          </span>
        </div>

        <div class="flex items-center justify-between py-1 border-b border-border-subtle/50">
          <span class="text-[#A1A1AA]">Data de referência</span>
          <span data-testid="details-reference-date" class="font-medium text-white">{{ portfolioValues.dateRangeLabel }}</span>
        </div>
      </div>

      <!-- Link Educativo: Entenda o cálculo da evolução patrimonial -->
      <button
        type="button"
        class="flex items-center gap-1.5 text-xs text-accent-yellow hover:underline pt-1 cursor-pointer"
        @click="isCalculationModalOpen = true"
      >
        <span>ⓘ</span>
        <span class="font-medium">Entenda o cálculo da evolução patrimonial</span>
      </button>
    </div>

    <!-- SEÇÃO: EVOLUÇÃO MENSAL (GRÁFICO DE BARRAS INTERATIVO AO TOQUE / CLIQUE) -->
    <div class="space-y-4 border-t border-border-subtle pt-5">
      <div class="flex items-center justify-between">
        <div>
          <h3 class="text-sm font-bold text-white">Evolução</h3>
          <p class="text-[11px] text-[#71717A]">Toque em uma barra para ver os valores do mês</p>
        </div>
      </div>

      <!-- Gráfico de Barras Mensais (J, F, M, A, M, J, J, A, S, O, N, D) -->
      <div class="bg-[#09090B]/60 rounded-2xl border border-border-subtle p-4 sm:p-5 space-y-3 overflow-hidden">
        <!-- Painel Informativo da Barra Selecionada / Clicada -->
        <div
          v-if="activeBar"
          data-testid="evolution-bar-info"
          class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono py-2 px-3 bg-surface rounded-xl border border-border-subtle"
        >
          <span class="text-white font-bold font-sans">{{ activeBar.name }}</span>
          <div v-if="activeBar.hasData" class="flex items-center gap-2.5">
            <span
              :class="activeBar.isPositive ? 'text-finance-pos font-extrabold' : 'text-finance-neg font-extrabold'"
            >
              {{ activeBar.returnPct > 0 ? '+' : '' }}{{ activeBar.returnPct.toFixed(2).replace('.', ',') }}%
            </span>
            <span class="text-border-subtle">|</span>
            <span
              :class="activeBar.returnCents >= 0 ? 'text-white font-bold' : 'text-finance-neg font-bold'"
            >
              {{
                isPrivacyActive
                  ? 'R$ •••••'
                  : formatCentsToBrl(activeBar.returnCents, { showSign: true })
              }}
            </span>
          </div>
          <span v-else class="text-[#71717A]">Sem movimentação no mês</span>
        </div>

        <div
          data-testid="evolution-bars-scroll-container"
          class="relative w-full overflow-x-auto no-scrollbar pb-1"
        >
          <div
            class="relative h-40 flex items-center justify-between min-w-full"
            :class="monthlyBars.length > 14 ? 'gap-1 w-max' : 'gap-1 sm:gap-2 w-full'"
          >
            <!-- Linha Central de Zero (Eixo Base) -->
            <div class="absolute inset-x-0 top-1/2 h-[1px] bg-[#27272A] pointer-events-none" />

            <!-- Barras Mensais Clicáveis -->
            <button
              v-for="(bar, idx) in monthlyBars"
              :key="idx"
              type="button"
              :data-testid="`evolution-bar-${idx}`"
              class="flex flex-col items-center justify-center h-full relative cursor-pointer group rounded-lg transition px-0.5 focus:outline-none"
              :class="[
                monthlyBars.length > 14 ? 'w-6 sm:w-7 shrink-0' : 'flex-1 min-w-0',
                selectedBarIdx === idx ? 'bg-white/5 ring-1 ring-accent-yellow/50' : 'hover:bg-white/5',
              ]"
              @click="handleBarClick(idx)"
              @mouseenter="handleBarHover(idx)"
            >
              <!-- Barra Superior (Positiva) -->
              <div class="flex-1 flex items-end justify-center w-full pb-0.5">
                <div
                  v-if="bar.hasData && bar.isPositive && bar.returnPct > 0"
                  class="w-2 sm:w-3 rounded-t-full transition-all"
                  :class="selectedBarIdx === idx ? 'bg-accent-yellow shadow-sm shadow-accent-yellow/50' : 'bg-[#E4E4E7] group-hover:bg-white'"
                  :style="{ height: `${Math.min(100, Math.max(18, (bar.returnPct / 14) * 100))}%` }"
                />
              </div>

              <!-- Rótulo do Mês no Centro -->
              <div
                class="h-5 flex items-center justify-center text-[10px] sm:text-xs font-bold transition"
                :class="selectedBarIdx === idx ? 'text-accent-yellow font-extrabold' : 'text-[#71717A] group-hover:text-white'"
              >
                {{ bar.month }}
              </div>

              <!-- Barra Inferior (Negativa) -->
              <div class="flex-1 flex items-start justify-center w-full pt-0.5">
                <div
                  v-if="bar.hasData && !bar.isPositive && bar.returnPct < 0"
                  class="w-2 sm:w-3 rounded-b-full transition-all"
                  :class="selectedBarIdx === idx ? 'bg-finance-neg shadow-sm shadow-finance-neg/50' : 'bg-[#52525B] group-hover:bg-[#A1A1AA]'"
                  :style="{ height: `${Math.min(100, Math.max(18, (Math.abs(bar.returnPct) / 14) * 100))}%` }"
                />
                <div
                  v-else-if="!bar.hasData"
                  class="w-1.5 h-1.5 rounded-full bg-[#27272A] mt-1"
                />
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- SEÇÃO: DETALHES DA EVOLUÇÃO (Tabela de Linhas Detalhadas) -->
    <div class="space-y-3 border-t border-border-subtle pt-5">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-bold text-white">Detalhes da evolução</h3>
        <span v-if="evolutionDetails.monthName" class="text-xs font-semibold text-accent-yellow">
          {{ evolutionDetails.monthName }}
        </span>
      </div>

      <div class="divide-y divide-border-subtle/50 text-xs">
        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Patrimônio inicial</span>
          <span class="font-mono font-medium text-white">
            {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(evolutionDetails.initialNetWorth) }}
          </span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Movimentações</span>
          <span
            class="font-mono font-medium"
            :class="evolutionDetails.movementsInCents >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
          >
            {{ evolutionDetails.movementsInCents >= 0 ? '↑' : '↓' }}
            {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(Math.abs(evolutionDetails.movementsInCents)) }}
          </span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Variação em R$</span>
          <span
            class="font-mono font-bold"
            :class="evolutionDetails.variationInCents >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
          >
            {{ evolutionDetails.variationInCents >= 0 ? '↑' : '↓' }}
            {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(Math.abs(evolutionDetails.variationInCents)) }}
          </span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Imposto de Renda pago</span>
          <span class="font-mono font-medium text-finance-neg">
            ↓ {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(Math.abs(evolutionDetails.irPaidInCents)) }}
          </span>
        </div>

        <div class="flex items-center justify-between py-2.5 font-bold">
          <span class="text-white">Patrimônio Final</span>
          <span class="font-mono text-white text-sm">
            {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(evolutionDetails.finalNetWorth) }}
          </span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Variação em %</span>
          <span
            class="font-mono font-bold"
            :class="evolutionDetails.profitPercent >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
          >
            {{ evolutionDetails.profitPercent >= 0 ? '↑' : '↓' }} {{ Math.abs(evolutionDetails.profitPercent).toFixed(2).replace('.', ',') }}%
          </span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Variação em % do {{ currentBenchmark.shortName }}</span>
          <span
            class="font-mono font-bold"
            :class="evolutionDetails.pctOfBenchmark >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
          >
            {{ evolutionDetails.pctOfBenchmark >= 0 ? '↑' : '↓' }} {{ Math.abs(evolutionDetails.pctOfBenchmark).toFixed(2).replace('.', ',') }}%
          </span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Var. líquida de IR em % do {{ currentBenchmark.shortName }}</span>
          <span
            class="font-mono font-bold"
            :class="evolutionDetails.liquidIrPercentOfBenchmark >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
          >
            {{ evolutionDetails.liquidIrPercentOfBenchmark >= 0 ? '↑' : '↓' }} {{ Math.abs(evolutionDetails.liquidIrPercentOfBenchmark).toFixed(2).replace('.', ',') }}%
          </span>
        </div>
      </div>
    </div>

    <!-- SEÇÃO: ESTATÍSTICAS NO PERÍODO -->
    <div class="space-y-3 border-t border-border-subtle pt-5 pb-4">
      <h3 class="text-sm font-bold text-white">Estatísticas no ano</h3>

      <div class="divide-y divide-border-subtle/50 text-xs">
        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Meses positivos</span>
          <span class="font-mono font-bold text-finance-pos">↑ {{ portfolioValues.posMonths }}</span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Meses negativos</span>
          <span class="font-mono font-bold text-finance-neg">↓ {{ portfolioValues.negMonths }}</span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Rentabilidade mensal max.</span>
          <span class="font-mono font-bold text-finance-pos">↑ {{ portfolioValues.maxMonthReturn.toFixed(2).replace('.', ',') }}%</span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Rentabilidade mensal min.</span>
          <span class="font-mono font-bold text-finance-neg">↓ {{ portfolioValues.minMonthReturn.toFixed(2).replace('.', ',') }}%</span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Meses acima do {{ currentBenchmark.shortName }}</span>
          <span class="font-mono font-bold text-finance-pos">↑ {{ portfolioValues.monthsAboveBm }}</span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Meses abaixo do {{ currentBenchmark.shortName }}</span>
          <span class="font-mono font-bold text-finance-neg">↓ {{ portfolioValues.monthsBelowBm }}</span>
        </div>

        <div class="flex items-center justify-between py-2">
          <span class="text-[#A1A1AA]">Volatilidade</span>
          <span class="font-mono font-medium text-white">{{ portfolioValues.volatility }}</span>
        </div>
      </div>
    </div>
    </template>

    <!-- ========================================================================= -->
    <!-- ABA 3 DEDICADA: HISTÓRICO & FLUXO PATRIMONIAL EM CARDS                    -->
    <!-- ========================================================================= -->
    <div
      v-else-if="userWealth.hasHistory"
      data-testid="evolution-historical-ledger-section"
      class="space-y-4 pt-1 pb-4"
    >
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 class="text-sm sm:text-base font-bold text-white flex items-center gap-2">
            <span>📊 Histórico Completo de Rentabilidade & Fluxo Patrimonial ({{ historyStartYear }}–{{ historyEndYear }})</span>
          </h3>
          <p class="text-[11px] text-[#71717A]">
            Série histórica real de {{ userWealth.summary.totalMonths }} meses ({{ userWealth.summary.startYearMonth }} a {{ userWealth.summary.endYearMonth }}) em cards mensais integrada com seus saltos de carreira e fechamento automático
          </p>
        </div>

        <button
          type="button"
          data-testid="btn-activate-since-2020"
          class="px-3 py-1.5 rounded-xl bg-accent-yellow/15 hover:bg-accent-yellow/25 border border-accent-yellow/35 text-accent-yellow text-xs font-bold transition cursor-pointer self-start sm:self-auto"
          @click="
            selectedYear = 'since_2020';
            displayMode = 'patrimonio';
          "
        >
          Ver Curva {{ historyStartYear }}–{{ historyEndYear }} no Gráfico ↑
        </button>
      </div>

      <!-- 4 KPIs Consolidados da Planilha Rentabilidade & Dashboard -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div class="bg-[#09090B]/70 border border-border-subtle rounded-xl p-3">
          <span class="block text-[10px] font-bold uppercase tracking-wider text-[#71717A]">
            Início ({{ userWealth.summary.startYearMonth }})
          </span>
          <span class="text-sm font-mono font-extrabold text-white mt-0.5 block">
            {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(userWealth.summary.initialNetWorthInCents) }}
          </span>
          <span class="text-[10px] text-[#A1A1AA]">
            Patr. Atual: {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(userWealth.summary.currentNetWorthInCents) }}
          </span>
        </div>

        <div class="bg-[#09090B]/70 border border-border-subtle rounded-xl p-3">
          <span class="block text-[10px] font-bold uppercase tracking-wider text-[#71717A]">
            Lucro Acumulado
          </span>
          <span class="text-sm font-mono font-extrabold text-finance-pos mt-0.5 block">
            {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(userWealth.summary.accumulatedProfitInCents) }}
          </span>
          <span class="text-[10px] text-finance-pos font-mono font-bold">
            +{{ userWealth.summary.totalProfitabilityPct.toFixed(2).replace('.', ',') }}% s/ capital (+{{ userWealth.summary.cumulativeSinceStartPct.toFixed(2).replace('.', ',') }}%)
          </span>
        </div>

        <div class="bg-[#09090B]/70 border border-border-subtle rounded-xl p-3">
          <span class="block text-[10px] font-bold uppercase tracking-wider text-[#71717A]">
            Média Mensal
          </span>
          <span class="text-sm font-mono font-extrabold text-finance-pos mt-0.5 block">
            +{{ userWealth.summary.averageMonthlyReturnPct.toFixed(2).replace('.', ',') }}%
          </span>
          <span class="text-[10px] text-[#A1A1AA]">Média de {{ userWealth.summary.totalMonths }} meses</span>
        </div>

        <div class="bg-[#09090B]/70 border border-border-subtle rounded-xl p-3">
          <span class="block text-[10px] font-bold uppercase tracking-wider text-[#71717A]">
            Retorno em {{ historyEndYear }}
          </span>
          <span class="text-sm font-mono font-extrabold text-accent-yellow mt-0.5 block">
            {{ userWealth.summary.ytd2026ReturnPct >= 0 ? '+' : '' }}{{ userWealth.summary.ytd2026ReturnPct.toFixed(2).replace('.', ',') }}%
          </span>
          <span class="text-[10px] text-[#A1A1AA]">Acumulado ano atual</span>
        </div>
      </div>

      <!-- Cards de Retorno Anual Fechado -->
      <div class="bg-[#09090B]/60 border border-border-subtle rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="font-bold text-white">Desempenho por Ano Fechado ({{ historyStartYear }}–{{ historyEndYear }})</span>
          <span class="font-mono font-bold text-accent-yellow">
            Média Anual: +{{ userWealth.summary.averageAnnualReturnPct.toFixed(2).replace('.', ',') }}%
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 pt-1">
          <button
            v-for="item in userWealth.annualReturns"
            :key="item.year"
            type="button"
            :data-testid="`xp-annual-card-${item.year}`"
            class="bg-surface/80 hover:bg-surface-hover border border-border-subtle rounded-xl p-2.5 flex flex-col items-center justify-between gap-1 transition cursor-pointer"
            :class="ledgerYearFilter === item.year ? 'ring-1 ring-accent-yellow border-accent-yellow' : ''"
            @click="ledgerYearFilter = item.year"
          >
            <span class="text-[11px] font-bold text-[#A1A1AA] font-mono">{{ item.year }}</span>
            <span
              class="text-xs font-mono font-extrabold"
              :class="item.returnPct >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
            >
              {{ item.returnPct >= 0 ? `+${item.returnPct.toFixed(1).replace('.', ',')}%` : `${item.returnPct.toFixed(1).replace('.', ',')}%` }}
            </span>
            <span class="text-[10px] font-mono text-[#71717A]">
              {{ isPrivacyActive ? 'R$ •••' : formatCentsToBrl(item.endNetWorthInCents) }}
            </span>
          </button>
        </div>
      </div>

      <!-- Filtros de Ano para os Cards Mensais -->
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          <button
            v-for="yr in availableLedgerYears"
            :key="yr"
            type="button"
            :data-testid="`ledger-filter-${yr}`"
            class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0"
            :class="
              ledgerYearFilter === yr
                ? 'bg-accent-yellow text-black border-accent-yellow'
                : 'bg-surface text-[#A1A1AA] border-border-subtle hover:text-white'
            "
            @click="ledgerYearFilter = yr"
          >
            {{ yr === 'ALL' ? `Todos (${userWealth.summary.totalMonths}m)` : yr }}
          </button>
        </div>

        <span class="text-[11px] text-[#71717A] font-mono">
          Exibindo {{ filteredLedgerRows.length }} meses
        </span>
      </div>

      <!-- Lista de Cards Mensais de Rentabilidade & Fluxo Patrimonial -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div
          v-for="row in filteredLedgerRows"
          :key="row.yearMonth"
          data-testid="ledger-month-card"
          :data-year-month="row.yearMonth"
          class="bg-[#09090B]/70 hover:bg-[#18181B]/90 border rounded-2xl p-4 space-y-3 transition"
          :class="row.isInProgress ? 'border-accent-yellow/40' : 'border-border-subtle'"
        >
          <!-- Topo do Card: Mês/Ref + Status + Marco de Carreira + Badge de Rentabilidade + Editar -->
          <div class="flex items-start justify-between gap-2">
            <div class="space-y-1.5 min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-sm font-extrabold text-white font-mono">
                  {{ row.refDate }}
                </span>
                <span class="text-xs text-[#A1A1AA]">
                  • {{ row.fullName }}
                </span>
                <span
                  v-if="row.isInProgress"
                  data-testid="badge-month-in-progress"
                  class="text-[10px] px-2 py-0.5 rounded-full bg-accent-yellow/15 text-accent-yellow border border-accent-yellow/35 font-bold uppercase tracking-wider"
                >
                  Em andamento
                </span>
                <span
                  v-else-if="row.isAutoGenerated"
                  data-testid="badge-month-auto"
                  class="text-[10px] px-2 py-0.5 rounded-full bg-finance-invest/15 text-finance-invest border border-finance-invest/30 font-bold uppercase tracking-wider"
                >
                  Automático
                </span>
                <span
                  v-else-if="row.isManualOverride"
                  data-testid="badge-month-edited"
                  class="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-[#D4D4D8] border border-white/15 font-bold uppercase tracking-wider"
                >
                  Editado
                </span>
              </div>

              <div
                v-if="getCareerMilestoneForMonth(row.yearMonth, userWealth.careerMilestones)"
                class="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-lg bg-accent-yellow/15 text-accent-yellow border border-accent-yellow/30 font-bold"
              >
                <span>💼</span>
                <span>{{ getCareerMilestoneForMonth(row.yearMonth, userWealth.careerMilestones)?.role }}</span>
              </div>
            </div>

            <div class="flex items-start gap-2 shrink-0">
              <div class="text-right">
                <span
                  class="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-mono font-extrabold border"
                  :class="
                    row.monthlyReturnPct >= 0
                      ? 'bg-finance-pos/10 text-finance-pos border-finance-pos/30'
                      : 'bg-finance-neg/10 text-finance-neg border-finance-neg/30'
                  "
                >
                  {{ row.monthlyReturnPct >= 0 ? `+${row.monthlyReturnPct.toFixed(2).replace('.', ',')}%` : `${row.monthlyReturnPct.toFixed(2).replace('.', ',')}%` }}
                </span>
                <span
                  class="block text-[11px] font-mono font-bold mt-1"
                  :class="row.monthlyProfitInCents >= 0 ? 'text-finance-pos' : 'text-finance-neg'"
                >
                  {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(row.monthlyProfitInCents, { showSign: true }) }}
                </span>
              </div>

              <button
                type="button"
                :data-testid="`btn-edit-ledger-month-${row.yearMonth}`"
                title="Editar fechamento do mês"
                aria-label="Editar fechamento do mês"
                class="p-1.5 rounded-lg bg-surface/80 hover:bg-surface-hover border border-border-subtle hover:border-accent-yellow/50 text-[#A1A1AA] hover:text-accent-yellow transition cursor-pointer"
                @click="openEditMonthModal(row)"
              >
                <AppIcon name="edit" size="13" />
              </button>
            </div>
          </div>

          <!-- Grid 2x2 de Fluxo Patrimonial do Mês -->
          <div class="grid grid-cols-2 gap-2 pt-2 border-t border-border-subtle/60 text-xs">
            <div class="bg-surface/60 rounded-xl p-2.5 border border-border-subtle/50">
              <span class="block text-[10px] uppercase tracking-wider text-[#71717A] font-semibold">
                Patr. Inicial
              </span>
              <span class="font-mono font-bold text-[#D4D4D8] mt-0.5 block">
                {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(row.initialNetWorthInCents) }}
              </span>
            </div>

            <div class="bg-surface/60 rounded-xl p-2.5 border border-border-subtle/50">
              <span class="block text-[10px] uppercase tracking-wider text-[#71717A] font-semibold">
                Patr. Final
              </span>
              <span class="font-mono font-extrabold text-white mt-0.5 block">
                {{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(row.finalNetWorthInCents) }}
              </span>
            </div>

            <div class="bg-surface/60 rounded-xl p-2.5 border border-border-subtle/50">
              <span class="block text-[10px] uppercase tracking-wider text-[#71717A] font-semibold">
                Ganhos (Entradas)
              </span>
              <span class="font-mono font-bold text-finance-pos mt-0.5 block">
                +{{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(row.incomeInCents) }}
              </span>
            </div>

            <div class="bg-surface/60 rounded-xl p-2.5 border border-border-subtle/50">
              <span class="block text-[10px] uppercase tracking-wider text-[#71717A] font-semibold">
                Gastos (Saídas)
              </span>
              <span class="font-mono font-bold text-finance-neg mt-0.5 block">
                -{{ isPrivacyActive ? 'R$ •••••' : formatCentsToBrl(row.expensesInCents) }}
              </span>
            </div>
          </div>

          <!-- Rodapé do Card: Evolução acumulada desde o início -->
          <div class="flex items-center justify-between text-[11px] pt-1 text-[#A1A1AA]">
            <span>Evolução desde {{ userWealth.series[0]?.refDate || '07/2020' }}</span>
            <span class="font-mono font-bold text-accent-yellow">
              {{ row.cumulativeReturnPct >= 0 ? '+' : '' }}{{ row.cumulativeReturnPct.toFixed(1).replace('.', ',') }}%
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- MODAL DE EDIÇÃO DE FECHAMENTO MENSAL (HISTÓRICO & FLUXO) -->
    <Teleport to="body">
      <div
        v-if="editingRow"
        data-testid="modal-edit-ledger-month"
        role="dialog"
        aria-modal="true"
        class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
        @click.self="closeEditMonthModal"
      >
        <div class="bg-surface border border-border-subtle rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 space-y-4 shadow-2xl">
        <div class="flex items-center justify-between border-b border-border-subtle pb-3">
          <div>
            <h4 class="text-sm sm:text-base font-bold text-white flex items-center gap-2">
              <span>Editar Fechamento • {{ editingRow.refDate }}</span>
            </h4>
            <p class="text-[11px] text-[#71717A] mt-0.5">
              {{ editingRow.fullName }} {{ editingRow.isInProgress ? '(Mês em andamento)' : '' }}
            </p>
          </div>
          <button
            type="button"
            class="text-[#A1A1AA] hover:text-white text-lg p-1 cursor-pointer"
            @click="closeEditMonthModal"
          >
            ✕
          </button>
        </div>

        <!-- Botão de Recalcular Automático a partir do Extrato -->
        <div class="flex items-center justify-between gap-2 bg-background/80 border border-border-subtle rounded-xl p-2.5">
          <div class="text-[11px] text-[#A1A1AA]">
            Puxar entradas, saídas e fechamento automaticamente do Extrato
          </div>
          <button
            type="button"
            data-testid="btn-recalc-auto-month"
            class="px-2.5 py-1.5 rounded-lg bg-finance-invest/15 hover:bg-finance-invest/25 border border-finance-invest/35 text-finance-invest text-[11px] font-bold whitespace-nowrap transition cursor-pointer shrink-0"
            @click="handleRecalculateAutoMonth"
          >
            Recalcular auto
          </button>
        </div>

        <!-- Campos de Edição 2x2 -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-[#A1A1AA] mb-1">
              Patr. Inicial (R$)
            </label>
            <input
              data-testid="input-edit-month-initial"
              :value="editInitialInput"
              type="text"
              inputmode="numeric"
              class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-xl px-3 py-2 text-xs font-mono font-bold text-white outline-none"
              @input="(e: Event) => {
                const target = e.target as HTMLInputElement;
                const sanitized = sanitizeCurrencyInput(target.value);
                editInitialInput = sanitized;
                target.value = sanitized;
              }"
              @blur="editInitialInput = normalizeCurrencyOnBlur(editInitialInput)"
            />
          </div>

          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-[#A1A1AA] mb-1">
              Patr. Final (R$)
            </label>
            <input
              data-testid="input-edit-month-final"
              :value="editFinalInput"
              type="text"
              inputmode="numeric"
              class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-xl px-3 py-2 text-xs font-mono font-extrabold text-white outline-none"
              @input="(e: Event) => {
                const target = e.target as HTMLInputElement;
                const sanitized = sanitizeCurrencyInput(target.value);
                editFinalInput = sanitized;
                target.value = sanitized;
              }"
              @blur="editFinalInput = normalizeCurrencyOnBlur(editFinalInput)"
            />
          </div>

          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-finance-pos mb-1">
              Ganhos / Entradas (R$)
            </label>
            <input
              data-testid="input-edit-month-income"
              :value="editIncomeInput"
              type="text"
              inputmode="numeric"
              class="w-full bg-background border border-border-subtle focus:border-finance-pos rounded-xl px-3 py-2 text-xs font-mono font-bold text-finance-pos outline-none"
              @input="(e: Event) => {
                const target = e.target as HTMLInputElement;
                const sanitized = sanitizeCurrencyInput(target.value);
                editIncomeInput = sanitized;
                target.value = sanitized;
              }"
              @blur="editIncomeInput = normalizeCurrencyOnBlur(editIncomeInput)"
            />
          </div>

          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-finance-neg mb-1">
              Gastos / Saídas (R$)
            </label>
            <input
              data-testid="input-edit-month-expenses"
              :value="editExpensesInput"
              type="text"
              inputmode="numeric"
              class="w-full bg-background border border-border-subtle focus:border-finance-neg rounded-xl px-3 py-2 text-xs font-mono font-bold text-finance-neg outline-none"
              @input="(e: Event) => {
                const target = e.target as HTMLInputElement;
                const sanitized = sanitizeCurrencyInput(target.value);
                editExpensesInput = sanitized;
                target.value = sanitized;
              }"
              @blur="editExpensesInput = normalizeCurrencyOnBlur(editExpensesInput)"
            />
          </div>
        </div>

        <!-- Preview de Variação & Rentabilidade -->
        <div class="flex items-center justify-between bg-background/70 border border-border-subtle/70 rounded-xl px-3 py-2 text-xs font-mono">
          <span class="text-[#A1A1AA] font-sans">Variação estimada</span>
          <div class="flex items-center gap-2">
            <span :class="editPreviewMetrics.profitCents >= 0 ? 'text-finance-pos font-bold' : 'text-finance-neg font-bold'">
              {{ formatCentsToBrl(editPreviewMetrics.profitCents, { showSign: true }) }}
            </span>
            <span
              class="px-2 py-0.5 rounded-md font-extrabold text-[11px]"
              :class="editPreviewMetrics.returnPct >= 0 ? 'bg-finance-pos/15 text-finance-pos' : 'bg-finance-neg/15 text-finance-neg'"
            >
              {{ editPreviewMetrics.returnPct >= 0 ? '+' : '' }}{{ editPreviewMetrics.returnPct.toFixed(2).replace('.', ',') }}%
            </span>
          </div>
        </div>

        <div class="flex items-center justify-end gap-2 pt-2 border-t border-border-subtle">
          <button
            type="button"
            class="px-3.5 py-2 rounded-xl bg-background hover:bg-surface-hover border border-border-subtle text-xs font-semibold text-[#A1A1AA] hover:text-white transition cursor-pointer"
            @click="closeEditMonthModal"
          >
            Cancelar
          </button>
          <button
            type="button"
            data-testid="btn-save-ledger-month"
            :disabled="isSavingSnapshot"
            class="px-4 py-2 rounded-xl bg-accent-yellow hover:bg-accent-yellow-hover text-black font-extrabold text-xs transition cursor-pointer disabled:opacity-50"
            @click="handleSaveEditedMonth"
          >
            {{ isSavingSnapshot ? 'Salvando...' : 'Salvar Fechamento' }}
          </button>
        </div>
      </div>
      </div>
    </Teleport>

    <!-- MODAL EDUCATIVO: Entenda o cálculo da evolução patrimonial -->
    <Teleport to="body">
      <div
        v-if="isCalculationModalOpen"
        data-testid="modal-calculation-info"
        role="dialog"
        aria-modal="true"
        class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
        @click.self="isCalculationModalOpen = false"
      >
        <div class="bg-surface border border-border-subtle rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto p-5 space-y-4 shadow-2xl">
          <div class="flex items-center justify-between border-b border-border-subtle pb-3">
            <h4 class="text-sm sm:text-base font-bold text-white flex items-center gap-2">
              <span>📊</span>
              <span>Cálculo da Evolução Patrimonial</span>
            </h4>
            <button
              type="button"
              class="text-[#A1A1AA] hover:text-white text-lg p-1"
              @click="isCalculationModalOpen = false"
            >
              ✕
            </button>
          </div>

          <div class="space-y-3 text-xs text-[#D4D4D8] leading-relaxed">
            <p>
              A metodologia segue o padrão do mercado financeiro e da <strong>XP Investimentos</strong>, utilizando o <strong>TWR (Time-Weighted Rate of Return)</strong> ou Retorno Ponderado pelo Tempo.
            </p>
            <div class="p-3 bg-background rounded-xl border border-border-subtle space-y-2">
              <h5 class="font-bold text-white flex items-center gap-1.5">
                <span>🎯 Neutralização de Fluxo de Caixa</span>
              </h5>
              <p class="text-[#A1A1AA]">
                Aportes e resgates (movimentações) não distorcem a sua taxa de rentabilidade percentual. Se você aportar R$ 50.000, o patrimônio sobe, mas sua rentabilidade percentual reflete estritamente o ganho dos investimentos.
              </p>
            </div>

            <div class="p-3 bg-background rounded-xl border border-border-subtle space-y-2">
              <h5 class="font-bold text-white flex items-center gap-1.5">
                <span>💰 Proventos e Impostos</span>
              </h5>
              <p class="text-[#A1A1AA]">
                Dividendos e JCP são somados automaticamente ao rendimento da carteira. Os tributos retidos na fonte (IRRF) ou recolhidos via DARF são contabilizados no campo "Imposto de Renda pago" e descontados na variação líquida.
              </p>
            </div>
          </div>

          <div class="pt-2 flex justify-end">
            <button
              type="button"
              class="px-4 py-2 bg-white text-black font-bold text-xs rounded-xl hover:bg-[#E4E4E7] transition"
              @click="isCalculationModalOpen = false"
            >
              Entendido
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
