<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { db, seedPopulatedDatabase, clearTestDatabase } from '@/adapters/out/storage/dexie-db';
import { cloudSyncService } from '@/adapters/out/storage/cloud-sync.service';
import { useAuth } from '@/adapters/in/ui/composables/useAuth';
import { Transaction } from '@/core/domain/transaction.entity';
import { Asset } from '@/core/domain/asset.entity';
import { CareerRecord } from '@/core/domain/career.entity';
import { MonthlySnapshot } from '@/core/domain/snapshot.entity';
import { isDanielProfile } from '@/shared/constants/wealth-history';
import {
  parseGoogleSheetByUrlOrPreset,
  commitUniversalImport,
} from '@/adapters/in/ingestion/universal-importer';
import AuthScreen from './adapters/in/ui/screens/AuthScreen.vue';
import HomeScreen from './adapters/in/ui/screens/HomeScreen.vue';
import TimelineScreen from './adapters/in/ui/screens/TimelineScreen.vue';
import InvestmentsScreen from './adapters/in/ui/screens/InvestmentsScreen.vue';
import CareerScreen from './adapters/in/ui/screens/CareerScreen.vue';
import PhaseSimulatorScreen from './adapters/in/ui/screens/PhaseSimulatorScreen.vue';
import AddTransactionModal from './adapters/in/ui/components/AddTransactionModal.vue';
import UniversalImportModal from './adapters/in/ui/components/UniversalImportModal.vue';
import type { ImportTargetModule } from '@/core/domain/canonical-ingestion.contract';
import AppIcon from '@/shared/components/icons/AppIcon.vue';
import {
  globalCurrency,
  toggleGlobalCurrency,
  usdExchangeRate,
  usdRateSource,
  fetchLiveUsdExchangeRate,
} from '@/shared/utils/currency';
import {
  syncPortfolioMarketQuotes,
  hydrateAssetWithPriceMeta,
} from '@/shared/utils/market-quotes';

export type ActiveTab = 'home' | 'timeline' | 'invest' | 'career' | 'phase-simulator';

const {
  currentUser,
  isAuthLoading,
  isAuthenticated,
  userDisplayName,
  userEmail,
  userInitials,
  initAuth,
  signOut,
} = useAuth();

const activeTab = ref<ActiveTab>('home');
const investInitialSubTab = ref<'custody' | 'evolution' | 'rebalance'>('custody');
const pageTransitionName = ref<'page-slide-left' | 'page-slide-right'>('page-slide-left');
const isPrivacyActive = ref(false);
const isAddModalOpen = ref(false);
const isUniversalImportOpen = ref(false);
const importTargetModule = ref<ImportTargetModule>('all');
const isUserMenuOpen = ref(false);
const isSyncingCloud = ref(false);
const transactionToEdit = ref<Transaction | null>(null);

const navItems: Array<{ key: ActiveTab; icon: string; label: string; shortLabel: string; testId: string }> = [
  { key: 'home', icon: 'home', label: 'Dashboard', shortLabel: 'Início', testId: 'nav-tab-home' },
  {
    key: 'timeline',
    icon: 'timeline',
    label: 'Extrato',
    shortLabel: 'Extrato',
    testId: 'nav-tab-timeline',
  },
  {
    key: 'invest',
    icon: 'invest',
    label: 'Investimentos',
    shortLabel: 'Investir',
    testId: 'nav-tab-invest',
  },
  {
    key: 'career',
    icon: 'career',
    label: 'Carreira',
    shortLabel: 'Carreira',
    testId: 'nav-tab-career',
  },
  {
    key: 'phase-simulator',
    icon: 'phase',
    label: 'Fases',
    shortLabel: 'Fases',
    testId: 'nav-tab-phase-simulator',
  },
];

watch(activeTab, (newTab, oldTab) => {
  const oldIdx = navItems.findIndex((item) => item.key === oldTab);
  const newIdx = navItems.findIndex((item) => item.key === newTab);
  pageTransitionName.value = newIdx >= oldIdx ? 'page-slide-left' : 'page-slide-right';

  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

function handleOpenAddModal() {
  transactionToEdit.value = null;
  isAddModalOpen.value = true;
}

function handleOpenImportModal(target: ImportTargetModule = 'all') {
  importTargetModule.value = target;
  isUniversalImportOpen.value = true;
}

function handleOpenEditModal(tx: Transaction) {
  transactionToEdit.value = tx;
  isAddModalOpen.value = true;
}

// Estados sincronizados com IndexedDB + Nuvem (Isolados por Perfil de Usuário)
const transactions = ref<Transaction[]>([]);
const assets = ref<Asset[]>([]);
const careerRecords = ref<CareerRecord[]>([]);
const snapshots = ref<MonthlySnapshot[]>([]);

const ACTIVE_USER_STORAGE_KEY = 'trajecta_active_user_id';
const OWNER_SYNC_VERSION_KEY = 'trajecta_owner_sheets_synced_v4';

const isOwnerProfile = computed(() =>
  isDanielProfile(userEmail.value, userDisplayName.value)
);

async function loadDatabaseData() {
  await db.ensureDefaultCategories();
  const [txs, asts, crs, snaps] = await Promise.all([
    db.transactions.toArray(),
    db.assets.toArray(),
    db.careerRecords.toArray(),
    db.snapshots.toArray(),
  ]);

  // 1. Deduplicação automática de Ativos (evita repetição de Saldo XP / ativos importados múltiplas vezes)
  const uniqueAssetMap = new Map<string, Asset>();
  const dupAssetIds: string[] = [];
  for (const a of asts) {
    const key = `${a.tickerOrName.toUpperCase().trim()}::${(a.institution || '').toUpperCase().trim()}`;
    if (!uniqueAssetMap.has(key)) {
      uniqueAssetMap.set(key, a);
    } else {
      dupAssetIds.push(a.id);
    }
  }
  if (dupAssetIds.length > 0) {
    await db.assets.bulkDelete(dupAssetIds);
    void Promise.all(dupAssetIds.map((id) => cloudSyncService.deleteAsset(id)));
  }

  // 2. Deduplicação automática de Marcos de Carreira (evita repetição de cargos na mesma data)
  const uniqueCareerMap = new Map<string, CareerRecord>();
  const dupCareerIds: string[] = [];
  for (const c of crs) {
    const key = `${c.startDate}:${c.role.toUpperCase().trim()}`;
    if (!uniqueCareerMap.has(key)) {
      uniqueCareerMap.set(key, c);
    } else {
      dupCareerIds.push(c.id);
    }
  }
  if (dupCareerIds.length > 0) {
    await db.careerRecords.bulkDelete(dupCareerIds);
    void Promise.all(dupCareerIds.map((id) => cloudSyncService.deleteCareerRecord(id)));
  }

  // 3. Deduplicação automática de Transações importadas (por dedupHash)
  const uniqueTxMap = new Map<string, Transaction>();
  const dupTxIds: string[] = [];
  for (const t of txs) {
    const key = t.dedupHash
      ? `hash:${t.dedupHash}`
      : t.id.startsWith('tx-imp-')
        ? `imp:${t.date}|${t.type}|${t.amountInCents}|${t.description.toUpperCase().trim()}`
        : `id:${t.id}`;
    if (!uniqueTxMap.has(key)) {
      uniqueTxMap.set(key, t);
    } else {
      dupTxIds.push(t.id);
    }
  }
  if (dupTxIds.length > 0) {
    await db.transactions.bulkDelete(dupTxIds);
    void Promise.all(dupTxIds.map((id) => cloudSyncService.deleteTransaction(id)));
  }

  transactions.value = Array.from(uniqueTxMap.values());
  assets.value = Array.from(uniqueAssetMap.values()).map((a) => hydrateAssetWithPriceMeta(a));
  careerRecords.value = Array.from(uniqueCareerMap.values());
  snapshots.value = snaps;
}

async function refreshLiveAssetQuotes(force = false) {
  if (import.meta.env?.MODE === 'test' || assets.value.length === 0) return;

  const result = await syncPortfolioMarketQuotes(
    assets.value,
    {
      updateLocalAsset: (id, changes) => db.assets.update(id, changes),
      upsertCloudAsset: (asset) => cloudSyncService.upsertAsset(asset),
    },
    { force }
  );

  if (result.updatedCount > 0) {
    await loadDatabaseData();
  }
}

let activeSyncPromise: Promise<void> | null = null;

async function syncAndLoadWorkspace() {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    isSyncingCloud.value = true;
    try {
      if (currentUser.value) {
        const activeUserId = currentUser.value.id;
        const previousUserId =
          typeof localStorage !== 'undefined'
            ? localStorage.getItem(ACTIVE_USER_STORAGE_KEY)
            : null;

        // Isolamento Multi-Usuário: limpa cache local caso troque de conta ou venha do modo visitante
        if (previousUserId !== activeUserId) {
          await clearTestDatabase();
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(ACTIVE_USER_STORAGE_KEY, activeUserId);
          }
        }

        await cloudSyncService.pullFromCloudToLocal();

        // Apenas para o perfil titular do Daniel em primeiro acesso (base totalmente vazia):
        // nunca sobrescreve ativos, transações ou carreira já existentes na nuvem/local.
        if (isOwnerProfile.value) {
          const [assetCount, txCount, careerCount, snapshotCount] = await Promise.all([
            db.assets.count(),
            db.transactions.count(),
            db.careerRecords.count(),
            db.snapshots.count(),
          ]);
          const isWorkspaceEmpty =
            assetCount === 0 && txCount === 0 && careerCount === 0 && snapshotCount === 0;

          if (isWorkspaceEmpty) {
            const parsed = await parseGoogleSheetByUrlOrPreset('both_sheets');
            await commitUniversalImport(parsed, { replaceExistingData: false });
          }

          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(OWNER_SYNC_VERSION_KEY, activeUserId);
          }
        }
      } else {
        const localCount = await db.transactions.count();
        if (localCount === 0) {
          await seedPopulatedDatabase();
        }
      }

      await loadDatabaseData();
      void refreshLiveAssetQuotes(false);
    } finally {
      isSyncingCloud.value = false;
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

// Bloqueia o zoom de pinça (pinch-to-zoom) para experiência de app nativo mobile
function preventPinchZoom(e: Event) {
  e.preventDefault();
}

function preventMultiTouchZoom(e: TouchEvent) {
  if (e.touches && e.touches.length > 1) {
    e.preventDefault();
  }
}

let usdRefreshTimer: ReturnType<typeof setInterval> | null = null;
let quotesRefreshTimer: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  if (typeof document !== 'undefined') {
    document.addEventListener('gesturestart', preventPinchZoom, { passive: false });
    document.addEventListener('gesturechange', preventPinchZoom, { passive: false });
    document.addEventListener('gestureend', preventPinchZoom, { passive: false });
    document.addEventListener('touchmove', preventMultiTouchZoom, { passive: false });
  }

  void fetchLiveUsdExchangeRate();
  usdRefreshTimer = setInterval(() => {
    void fetchLiveUsdExchangeRate({ force: true });
  }, 60_000);

  quotesRefreshTimer = setInterval(() => {
    void refreshLiveAssetQuotes(true);
  }, 5 * 60_000);

  await initAuth();
  await syncAndLoadWorkspace();
});

onUnmounted(() => {
  if (usdRefreshTimer) {
    clearInterval(usdRefreshTimer);
    usdRefreshTimer = null;
  }
  if (quotesRefreshTimer) {
    clearInterval(quotesRefreshTimer);
    quotesRefreshTimer = null;
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('gesturestart', preventPinchZoom);
    document.removeEventListener('gesturechange', preventPinchZoom);
    document.removeEventListener('gestureend', preventPinchZoom);
    document.removeEventListener('touchmove', preventMultiTouchZoom);
  }
});

watch(activeTab, (newTab) => {
  if (newTab === 'invest') {
    void refreshLiveAssetQuotes(false);
  }
});

watch(
  () => currentUser.value?.id,
  async (newUserId) => {
    if (newUserId) {
      await syncAndLoadWorkspace();
    }
  }
);

async function handleDeleteTransaction(id: string) {
  await db.transactions.delete(id);
  await cloudSyncService.deleteTransaction(id);
  await loadDatabaseData();
}

async function handleLogout() {
  isUserMenuOpen.value = false;
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
  }
  await clearTestDatabase();
  await loadDatabaseData();
  await signOut();
}
</script>

<template>
  <!-- TELA DE CARREGAMENTO DE SESSÃO -->
  <div
    v-if="isAuthLoading"
    class="min-h-[100dvh] bg-background text-[#F4F4F5] flex flex-col items-center justify-center p-6 gap-3"
  >
    <div
      class="w-11 h-11 rounded-2xl bg-accent-yellow flex items-center justify-center font-extrabold text-black text-xl animate-pulse"
    >
      T
    </div>
    <p class="text-xs font-medium text-finance-neutral">Carregando sua trajetória...</p>
  </div>

  <!-- TELA DE LOGIN / CADASTRO (QUANDO NÃO AUTENTICADO) -->
  <AuthScreen
    v-else-if="!isAuthenticated"
    @authenticated="syncAndLoadWorkspace"
  />

  <!-- APLICAÇÃO PRINCIPAL (MOBILE-FIRST & CLOUD SYNC) -->
  <div v-else class="min-h-[100dvh] flex flex-col bg-background text-[#F4F4F5] overflow-x-hidden">
    <!-- TOP BAR -->
    <header
      class="border-b border-border-subtle bg-surface/95 backdrop-blur-md sticky top-0 z-40 px-3.5 sm:px-6 lg:px-8 py-2.5 sm:py-3.5 pt-safe flex items-center justify-between gap-2"
    >
      <div class="flex items-center gap-2.5 min-w-0">
        <div
          class="w-8 h-8 shrink-0 rounded-lg bg-accent-yellow flex items-center justify-center font-extrabold text-black text-base shadow-sm shadow-accent-yellow/20"
        >
          T
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-1.5">
            <span class="font-bold text-sm sm:text-base tracking-tight text-white">
              Trajecta
            </span>
            <span
              data-testid="cloud-sync-indicator"
              :title="isSyncingCloud ? 'Sincronizando com a nuvem...' : 'Salvo na nuvem'"
              :aria-label="isSyncingCloud ? 'Sincronizando com a nuvem' : 'Salvo na nuvem'"
              class="w-6 h-6 rounded-full flex items-center justify-center shrink-0 border transition-colors"
              :class="
                isSyncingCloud
                  ? 'bg-accent-yellow/15 text-accent-yellow border-accent-yellow/30 animate-pulse'
                  : 'bg-finance-pos/15 text-finance-pos border-finance-pos/30'
              "
            >
              <AppIcon :name="isSyncingCloud ? 'cloud-sync' : 'cloud-check'" size="13" />
            </span>
          </div>
          <p class="text-xs text-[#71717A] hidden sm:block">
            Sua trajetória da carreira ao patrimônio
          </p>
        </div>
      </div>

      <!-- CONTROLES GLOBAIS -->
      <div class="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        <!-- Botão de Importação no Topo (Exibido apenas em telas que não possuem o botão minimalista ao lado de Adicionar) -->
        <button
          v-if="activeTab === 'home' || activeTab === 'phase-simulator'"
          data-testid="btn-open-universal-import"
          type="button"
          class="min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-border-subtle bg-background hover:border-accent-yellow/50 text-xs font-semibold text-white flex items-center gap-1.5 transition cursor-pointer shrink-0"
          title="Importar Planilhas Google Sheets, Excel, PDF ou Extratos"
          @click="handleOpenImportModal('all')"
        >
          <AppIcon name="upload" size="14" class="text-accent-yellow" />
          <span class="hidden sm:inline">Importar</span>
        </button>

        <!-- Toggle Modo Privacidade -->
        <button
          data-testid="privacy-toggle"
          type="button"
          class="min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-border-subtle bg-background text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
          :class="
            isPrivacyActive
              ? 'border-accent-yellow text-accent-yellow'
              : 'text-finance-neutral hover:text-white hover:border-[#3F3F46]'
          "
          :aria-label="isPrivacyActive ? 'Desativar modo privacidade' : 'Ativar modo privacidade'"
          @click="isPrivacyActive = !isPrivacyActive"
        >
          <AppIcon :name="isPrivacyActive ? 'eye-off' : 'eye'" size="14" />
          <span class="hidden md:inline">
            {{ isPrivacyActive ? 'Privacidade' : 'Privacidade' }}
          </span>
        </button>

        <!-- Toggle Moeda Global (BRL / USD) — Apenas Bandeira + Código (Tamanho Fixo) -->
        <button
          data-testid="currency-toggle"
          type="button"
          class="h-9 px-2.5 sm:px-3 rounded-xl border border-border-subtle bg-background text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer hover:border-[#3F3F46] shrink-0"
          :class="globalCurrency === 'USD' ? 'border-accent-yellow/40 text-accent-yellow bg-accent-yellow/5' : 'text-white'"
          :title="
            globalCurrency === 'BRL'
              ? `Mudar para Dólar (USD) • US$ 1 = R$ ${usdExchangeRate.toFixed(2).replace('.', ',')} (${usdRateSource})`
              : `Mudar para Real (BRL) • US$ 1 = R$ ${usdExchangeRate.toFixed(2).replace('.', ',')} (${usdRateSource})`
          "
          @click="toggleGlobalCurrency"
        >
          <span class="text-sm leading-none">{{ globalCurrency === 'BRL' ? '🇧🇷' : '🇺🇸' }}</span>
          <span class="font-mono font-bold text-[11px] sm:text-xs leading-none">{{ globalCurrency }}</span>
        </button>

        <!-- Botão (+) — Visível no topo apenas quando na aba de Extrato -->
        <Transition name="trajecta-popover">
          <button
            v-if="activeTab === 'timeline'"
            data-testid="fab-add-transaction"
            type="button"
            class="hidden md:flex min-h-[36px] px-3.5 py-1.5 rounded-xl bg-accent-yellow hover:bg-accent-yellow-hover text-black font-bold text-xs items-center gap-1.5 shadow-sm shadow-accent-yellow/20 transition transform active:scale-95 cursor-pointer"
            @click="handleOpenAddModal"
          >
            <AppIcon name="plus" size="14" stroke-width="2.5" />
            <span>Lançar</span>
          </button>
        </Transition>

        <!-- Menu de Perfil & Opções Mobile -->
        <div class="relative">
          <button
            type="button"
            data-testid="btn-user-menu"
            :aria-expanded="isUserMenuOpen"
            class="w-9 h-9 rounded-xl bg-background border border-border-subtle hover:border-accent-yellow/60 text-xs font-extrabold text-accent-yellow flex items-center justify-center transition duration-200 cursor-pointer"
            :class="isUserMenuOpen ? 'border-accent-yellow ring-2 ring-accent-yellow/25 scale-95' : ''"
            aria-label="Menu da conta"
            @click="isUserMenuOpen = !isUserMenuOpen"
          >
            {{ userInitials }}
          </button>

          <!-- Dropdown / Popover de Conta -->
          <div
            v-if="isUserMenuOpen"
            class="fixed inset-0 z-40"
            @click="isUserMenuOpen = false"
          />
          <Transition name="trajecta-popover">
            <div
              v-if="isUserMenuOpen"
              data-testid="user-menu-dropdown"
              class="absolute right-0 mt-2 w-72 rounded-2xl bg-surface border border-border-subtle shadow-2xl p-4 z-50 space-y-3"
            >
              <div class="border-b border-border-subtle pb-3">
                <div class="text-xs font-bold text-white break-words">{{ userDisplayName }}</div>
                <div class="text-[11px] text-finance-neutral break-all">{{ userEmail }}</div>
                <div class="mt-1.5 inline-flex items-center gap-1.5 text-[10px] font-semibold">
                  <span class="w-2 h-2 rounded-full bg-finance-pos" />
                  <span class="text-finance-pos">
                    {{ isSyncingCloud ? 'Sincronizando com a nuvem...' : 'Salvo na nuvem' }}
                  </span>
                </div>
              </div>

              <div class="pt-1">
                <button
                  type="button"
                  data-testid="btn-logout"
                  class="w-full py-2 px-3 rounded-xl bg-finance-neg/10 hover:bg-finance-neg/20 border border-finance-neg/25 text-finance-neg text-xs font-bold flex items-center justify-center gap-2 transition"
                  @click="handleLogout"
                >
                  <span>🚪</span>
                  <span>{{ currentUser ? 'Sair da Conta' : 'Voltar para Tela de Login' }}</span>
                </button>
              </div>
            </div>
          </Transition>
        </div>
      </div>
    </header>

    <!-- NAVEGAÇÃO SUPERIOR (APENAS DESKTOP / TABLET >= md) -->
    <nav
      class="hidden md:flex bg-[#121215] border-b border-border-subtle px-4 lg:px-8 items-center gap-1 overflow-x-auto no-scrollbar"
      role="tablist"
      aria-label="Navegação Principal Desktop"
    >
      <button
        v-for="item in navItems"
        :key="item.key"
        :data-testid="item.testId"
        type="button"
        role="tab"
        :aria-selected="activeTab === item.key"
        class="px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 flex items-center gap-2 whitespace-nowrap transition-all duration-200 ease-out cursor-pointer"
        :class="
          activeTab === item.key
            ? 'border-accent-yellow text-accent-yellow bg-accent-yellow/[0.04]'
            : 'border-transparent text-finance-neutral hover:text-white hover:bg-white/[0.02]'
        "
        @click="activeTab = item.key"
      >
        <AppIcon
          :name="item.icon"
          size="15"
          class="transition-transform duration-200"
          :class="activeTab === item.key ? 'scale-110' : ''"
        />
        <span>{{ item.label }}</span>
      </button>
    </nav>

    <!-- FAIXA MINIMALISTA DE COTAÇÃO EMBAIXO DO TOPO (EXIBIDA QUANDO EM USD) -->
    <div
      v-if="globalCurrency === 'USD'"
      data-testid="usd-exchange-subbar"
      class="bg-[#121215]/70 border-b border-border-subtle/50 px-3.5 sm:px-6 lg:px-8 py-1"
    >
      <div class="max-w-7xl mx-auto flex items-center justify-between gap-2 text-[10px] font-mono text-[#71717A]">
        <div class="flex items-center gap-1.5 truncate">
          <span class="w-1.5 h-1.5 rounded-full bg-finance-pos shrink-0" />
          <span class="text-[#A1A1AA]">US$ 1 = R$ {{ usdExchangeRate.toFixed(2).replace('.', ',') }}</span>
          <span class="text-[#3F3F46]">•</span>
          <span class="truncate">{{ usdRateSource }}</span>
        </div>
        <span class="text-[#52525B] hidden sm:inline shrink-0">Tempo real</span>
      </div>
    </div>

    <!-- CONTEÚDO DA ABA ATIVA (Com transição direcional suave e espaçamento inferior seguro no iOS Mobile) -->
    <main class="flex-1 px-3 sm:px-5 lg:px-8 py-4 sm:py-6 pb-safe-nav md:pb-8 max-w-7xl mx-auto w-full">
      <Transition :name="pageTransitionName" mode="out-in">
        <HomeScreen
          v-if="activeTab === 'home'"
          key="screen-home"
          :transactions="transactions"
          :assets="assets"
          :snapshots="snapshots"
          :career-records="careerRecords"
          :is-privacy-active="isPrivacyActive"
          @open-add-modal="handleOpenAddModal"
          @open-import-modal="handleOpenImportModal('all')"
          @navigate-to-timeline="activeTab = 'timeline'"
          @navigate-to-invest="investInitialSubTab = 'custody'; activeTab = 'invest'"
          @navigate-to-evolution="investInitialSubTab = 'evolution'; activeTab = 'invest'"
          @navigate-to-career="activeTab = 'career'"
          @navigate-to-simulator="activeTab = 'phase-simulator'"
        />

        <TimelineScreen
          v-else-if="activeTab === 'timeline'"
          key="screen-timeline"
          :transactions="transactions"
          :is-privacy-active="isPrivacyActive"
          @open-add-modal="handleOpenAddModal"
          @open-import-modal="handleOpenImportModal('transactions')"
          @edit-transaction="handleOpenEditModal"
          @delete-transaction="handleDeleteTransaction"
        />

        <InvestmentsScreen
          v-else-if="activeTab === 'invest'"
          key="screen-invest"
          :assets="assets"
          :transactions="transactions"
          :snapshots="snapshots"
          :career-records="careerRecords"
          :is-privacy-active="isPrivacyActive"
          :initial-sub-tab="investInitialSubTab"
          @refresh-data="loadDatabaseData"
          @open-import-modal="handleOpenImportModal('assets')"
          @navigate-to-simulator="activeTab = 'phase-simulator'"
          @navigate-to-timeline="activeTab = 'timeline'"
          @navigate-to-home="activeTab = 'home'"
        />

        <CareerScreen
          v-else-if="activeTab === 'career'"
          key="screen-career"
          :career-records="careerRecords"
          :is-privacy-active="isPrivacyActive"
          @refresh-data="loadDatabaseData"
          @open-import-modal="handleOpenImportModal('career')"
          @navigate-to-simulator="activeTab = 'phase-simulator'"
          @navigate-to-timeline="activeTab = 'timeline'"
        />

        <PhaseSimulatorScreen
          v-else-if="activeTab === 'phase-simulator'"
          key="screen-phase-simulator"
          :assets="assets"
          :career-records="careerRecords"
          :transactions="transactions"
          :is-privacy-active="isPrivacyActive"
          @navigate-to-invest="activeTab = 'invest'"
          @navigate-to-career="activeTab = 'career'"
          @navigate-to-timeline="activeTab = 'timeline'"
        />
      </Transition>
    </main>

    <!-- BOTTOM NAVIGATION BAR NATIVA FLUTUANTE (ESTILO FLOATING ISLAND DOCK - 5 ABAS) -->
    <nav
      data-testid="mobile-bottom-nav"
      class="md:hidden fixed bottom-3 inset-x-3 z-40 bg-[#121215]/95 backdrop-blur-xl border border-white/10 rounded-2xl p-1 shadow-2xl flex items-center justify-around gap-1"
      role="tablist"
      aria-label="Navegação Mobile"
    >
      <button
        v-for="item in navItems"
        :key="`mob-${item.key}`"
        :data-testid="`mobile-${item.testId}`"
        type="button"
        role="tab"
        :aria-selected="activeTab === item.key"
        class="flex-1 flex flex-col items-center justify-center py-2 px-1 rounded-xl transition-all duration-200 ease-out relative min-w-0 cursor-pointer active:scale-95"
        :class="
          activeTab === item.key
            ? 'bg-[#27272A] text-accent-yellow font-bold shadow-sm'
            : 'text-finance-neutral hover:text-white font-medium hover:bg-surface-hover/30'
        "
        @click="activeTab = item.key"
      >
        <AppIcon
          :name="item.icon"
          size="18"
          class="mb-1 transition-transform duration-200"
          :class="activeTab === item.key ? 'scale-110 -translate-y-0.5' : ''"
        />
        <span class="text-[10px] tracking-tight whitespace-nowrap">{{ item.shortLabel }}</span>
      </button>
    </nav>

    <!-- MODAL GLOBAL (+) DE TRANSAÇÕES -->
    <AddTransactionModal
      :is-open="isAddModalOpen"
      :transaction-to-edit="transactionToEdit"
      @close="
        isAddModalOpen = false;
        transactionToEdit = null;
      "
      @success="loadDatabaseData"
    />

    <!-- CENTRAL DE IMPORTAÇÃO UNIVERSAL (PLANILHAS GOOGLE SHEETS, EXCEL, PDF, OFX) -->
    <UniversalImportModal
      :is-open="isUniversalImportOpen"
      :initial-target-module="importTargetModule"
      :is-owner-profile="isOwnerProfile"
      @close="isUniversalImportOpen = false"
      @success="loadDatabaseData"
    />
  </div>
</template>
