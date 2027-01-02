<script setup lang="ts">
import { ref, watch, computed } from 'vue';
import { db } from '@/adapters/out/storage/dexie-db';
import { cloudSyncService } from '@/adapters/out/storage/cloud-sync.service';
import { Asset, type AssetPriceSource } from '@/core/domain/asset.entity';
import { parseBrlToCents, formatCentsToDecimal } from '@/shared/utils/currency';
import {
  fetchSingleAssetQuote,
  isAssetQuotable,
  saveAssetPriceMeta,
  formatQuoteUpdatedTime,
} from '@/shared/utils/market-quotes';
import AppIcon from '@/shared/components/icons/AppIcon.vue';

export interface AddAssetModalProps {
  isOpen: boolean;
  assetToEdit?: Asset | null;
  availableClasses?: Array<{ key: string; label: string }>;
}

const props = withDefaults(defineProps<AddAssetModalProps>(), {
  assetToEdit: null,
  availableClasses: () => [
    { key: 'renda_fixa', label: 'Renda Fixa & Tesouro' },
    { key: 'fiis', label: 'Fundos Imobiliários (FIIs)' },
    { key: 'acoes_br', label: 'Ações Brasileiras' },
    { key: 'internacional', label: 'Internacional / BDRs' },
    { key: 'cripto', label: 'Criptoativos' },
    { key: 'reserva_emergencia', label: 'Reserva de Emergência' },
  ],
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'success'): void;
}>();

const tickerOrName = ref('');
const assetClass = ref<string>('acoes_br');
const institution = ref('BTG Pactual');
const quantityStr = ref('100');
const priceStr = ref('');
const currentPriceStr = ref('');
const targetPercentStr = ref('25');
const priceSource = ref<AssetPriceSource>('manual');
const priceSourceProvider = ref<string | undefined>(undefined);
const priceUpdatedAt = ref<string | undefined>(undefined);
const isFetchingQuote = ref(false);
const quoteFeedback = ref<string | null>(null);
const errorMessage = ref<string | null>(null);

const isEditMode = computed(() => Boolean(props.assetToEdit));
const canFetchApiQuote = computed(() => isAssetQuotable(tickerOrName.value, assetClass.value));
const formattedUpdatedAgo = computed(() => formatQuoteUpdatedTime(priceUpdatedAt.value));

watch(
  () => [props.isOpen, props.assetToEdit],
  ([open]) => {
    if (open) {
      errorMessage.value = null;
      quoteFeedback.value = null;
      isFetchingQuote.value = false;
      if (props.assetToEdit) {
        tickerOrName.value = props.assetToEdit.tickerOrName;
        assetClass.value = props.assetToEdit.assetClass;
        institution.value = props.assetToEdit.institution;
        quantityStr.value = String(props.assetToEdit.totalQuantity);
        priceStr.value = formatCentsToDecimal(props.assetToEdit.averagePriceInCents);
        currentPriceStr.value = formatCentsToDecimal(props.assetToEdit.currentPriceInCents);
        targetPercentStr.value = String(props.assetToEdit.targetPercent);
        priceSource.value = props.assetToEdit.priceSource === 'api' ? 'api' : 'manual';
        priceSourceProvider.value = props.assetToEdit.priceSourceProvider;
        priceUpdatedAt.value = props.assetToEdit.priceUpdatedAt;
      } else {
        tickerOrName.value = '';
        assetClass.value = 'acoes_br';
        institution.value = 'BTG Pactual';
        quantityStr.value = '100';
        priceStr.value = '';
        currentPriceStr.value = '';
        targetPercentStr.value = '25';
        priceSource.value = 'manual';
        priceSourceProvider.value = undefined;
        priceUpdatedAt.value = undefined;
      }
    }
  },
  { immediate: true }
);

function handleCurrentPriceManualInput() {
  priceSource.value = 'manual';
  priceSourceProvider.value = undefined;
  priceUpdatedAt.value = new Date().toISOString();
  quoteFeedback.value = null;
}

async function handleFetchQuoteFromApi() {
  if (!canFetchApiQuote.value || isFetchingQuote.value) return;

  isFetchingQuote.value = true;
  quoteFeedback.value = null;

  try {
    const quote = await fetchSingleAssetQuote(tickerOrName.value, assetClass.value, { force: true });
    if (quote && quote.priceInCents > 0) {
      currentPriceStr.value = formatCentsToDecimal(quote.priceInCents);
      priceSource.value = 'api';
      priceSourceProvider.value = quote.provider;
      priceUpdatedAt.value = quote.updatedAt;
      quoteFeedback.value = null;
    } else {
      quoteFeedback.value =
        'Não foi possível obter a cotação automática para este ticker. Você pode informar o valor manualmente.';
    }
  } catch {
    quoteFeedback.value = 'Erro ao consultar a API de cotações. Tente novamente ou informe manualmente.';
  } finally {
    isFetchingQuote.value = false;
  }
}

function handleClose() {
  emit('close');
}

async function handleSubmit() {
  errorMessage.value = null;

  const ticker = tickerOrName.value.trim().toUpperCase();
  if (!ticker) {
    errorMessage.value = 'O código ou nome do ativo é obrigatório.';
    return;
  }

  const qty = parseFloat(quantityStr.value.replace(',', '.'));
  if (isNaN(qty) || qty <= 0) {
    errorMessage.value = 'A quantidade deve ser maior que zero.';
    return;
  }

  const priceInCents = parseBrlToCents(priceStr.value);
  if (priceInCents <= 0) {
    errorMessage.value = 'O preço unitário deve ser maior que zero.';
    return;
  }

  const currentPriceInCents = currentPriceStr.value.trim()
    ? parseBrlToCents(currentPriceStr.value)
    : priceInCents;

  const targetPercent = parseFloat(targetPercentStr.value) || 0;

  try {
    const now = new Date().toISOString();

    if (props.assetToEdit) {
      const resolvedSource: AssetPriceSource =
        canFetchApiQuote.value && priceSource.value === 'api' ? 'api' : 'manual';
      const resolvedProvider = resolvedSource === 'api' ? priceSourceProvider.value : undefined;
      const resolvedUpdatedAt = priceUpdatedAt.value || now;

      const updatedAsset: Asset = {
        ...props.assetToEdit,
        tickerOrName: ticker,
        assetClass: assetClass.value as any,
        institution: institution.value.trim(),
        totalQuantity: qty,
        averagePriceInCents: priceInCents,
        currentPriceInCents: currentPriceInCents > 0 ? currentPriceInCents : priceInCents,
        priceSource: resolvedSource,
        priceSourceProvider: resolvedProvider,
        priceUpdatedAt: resolvedUpdatedAt,
        targetPercent,
        updatedAt: now,
      };

      await db.assets.update(props.assetToEdit.id, {
        tickerOrName: updatedAsset.tickerOrName,
        assetClass: updatedAsset.assetClass,
        institution: updatedAsset.institution,
        totalQuantity: updatedAsset.totalQuantity,
        averagePriceInCents: updatedAsset.averagePriceInCents,
        currentPriceInCents: updatedAsset.currentPriceInCents,
        priceSource: updatedAsset.priceSource,
        priceSourceProvider: updatedAsset.priceSourceProvider,
        priceUpdatedAt: updatedAsset.priceUpdatedAt,
        targetPercent: updatedAsset.targetPercent,
        updatedAt: now,
      });
      saveAssetPriceMeta(updatedAsset.id, {
        priceSource: resolvedSource,
        priceSourceProvider: resolvedProvider,
        priceUpdatedAt: resolvedUpdatedAt,
      });
      await cloudSyncService.upsertAsset(updatedAsset);
    } else {
      const existing = await db.assets.where('tickerOrName').equals(ticker).first();

      if (existing) {
        // Atualiza quantidade e recalcula preço médio ponderado
        const currentTotal = existing.totalQuantity * existing.averagePriceInCents;
        const newTotal = qty * priceInCents;
        const newQty = existing.totalQuantity + qty;
        const newAvgPrice = Math.round((currentTotal + newTotal) / newQty);

        const updatedAsset: Asset = {
          ...existing,
          totalQuantity: newQty,
          averagePriceInCents: newAvgPrice,
          currentPriceInCents: priceInCents,
          priceSource: 'manual',
          priceSourceProvider: undefined,
          priceUpdatedAt: now,
          targetPercent: targetPercent || existing.targetPercent,
          updatedAt: now,
        };

        await db.assets.update(existing.id, {
          totalQuantity: updatedAsset.totalQuantity,
          averagePriceInCents: updatedAsset.averagePriceInCents,
          currentPriceInCents: updatedAsset.currentPriceInCents,
          priceSource: 'manual',
          priceSourceProvider: undefined,
          priceUpdatedAt: now,
          targetPercent: updatedAsset.targetPercent,
          updatedAt: now,
        });
        saveAssetPriceMeta(updatedAsset.id, {
          priceSource: 'manual',
          priceSourceProvider: undefined,
          priceUpdatedAt: now,
        });
        await cloudSyncService.upsertAsset(updatedAsset);
      } else {
        const newAsset: Asset = {
          id: `asset-${Date.now()}`,
          tickerOrName: ticker,
          assetClass: assetClass.value as any,
          institution: institution.value.trim(),
          totalQuantity: qty,
          averagePriceInCents: priceInCents,
          currentPriceInCents: priceInCents,
          priceSource: 'manual',
          priceUpdatedAt: now,
          targetPercent,
          createdAt: now,
          updatedAt: now,
        };
        await db.assets.add(newAsset);
        saveAssetPriceMeta(newAsset.id, {
          priceSource: 'manual',
          priceSourceProvider: undefined,
          priceUpdatedAt: now,
        });
        await cloudSyncService.upsertAsset(newAsset);
      }
    }

    emit('success');
    emit('close');

    tickerOrName.value = '';
    priceStr.value = '';
    currentPriceStr.value = '';
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erro ao salvar ativo.';
    errorMessage.value = msg;
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-100 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="isOpen"
        data-testid="modal-add-asset"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-asset-title"
        class="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
        @click.self="handleClose"
        @keydown.esc="handleClose"
      >
        <div
          class="bg-surface border-t sm:border border-border-subtle rounded-t-3xl sm:rounded-2xl w-full max-w-md shadow-2xl overflow-y-auto max-h-[92dvh] sm:my-8 pb-safe transform transition-all"
        >
          <!-- Alça de Arraste Mobile -->
          <div class="w-10 h-1 bg-[#3F3F46] rounded-full mx-auto mt-3 mb-1 sm:hidden" />
          <!-- Header do Diálogo -->
          <div class="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
            <h3 id="modal-asset-title" class="font-bold text-base text-white flex items-center gap-2">
              <span>{{ isEditMode ? 'Editar Ativo em Carteira' : 'Novo Ativo em Carteira' }}</span>
              <span
                class="text-[10px] bg-finance-invest/10 text-finance-invest px-2 py-0.5 rounded font-bold uppercase"
              >
                Preço Médio
              </span>
            </h3>
            <button
              type="button"
              class="text-finance-neutral hover:text-white text-lg transition p-1 rounded-md"
              @click="handleClose"
            >
              ✕
            </button>
          </div>

          <!-- Formulário -->
          <form class="p-6 space-y-4" @submit.prevent="handleSubmit">
            <div
              v-if="errorMessage"
              class="p-3 rounded-lg bg-finance-neg/10 border border-finance-neg/30 text-finance-neg text-xs font-medium"
            >
              {{ errorMessage }}
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-finance-neutral mb-1">
                  Ticker / Nome
                </label>
                <input
                  v-model="tickerOrName"
                  type="text"
                  data-testid="input-asset-ticker"
                  placeholder="Ex: PETR4"
                  class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white uppercase font-mono outline-none transition"
                />
              </div>
              <div>
                <label class="block text-xs font-semibold text-finance-neutral mb-1">
                  Classe do Ativo
                </label>
                <select
                  v-model="assetClass"
                  class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white outline-none transition"
                >
                  <option
                    v-for="cls in availableClasses"
                    :key="cls.key"
                    :value="cls.key"
                  >
                    {{ cls.label }}
                  </option>
                </select>
              </div>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-finance-neutral mb-1">
                  Corretora / Instituição
                </label>
                <input
                  v-model="institution"
                  type="text"
                  placeholder="Ex: BTG Pactual"
                  class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white outline-none transition"
                />
              </div>
              <div>
                <label class="block text-xs font-semibold text-finance-neutral mb-1">
                  Meta na Carteira (%)
                </label>
                <input
                  v-model="targetPercentStr"
                  type="number"
                  placeholder="Ex: 25"
                  min="0"
                  max="100"
                  class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white font-mono outline-none transition"
                />
              </div>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-finance-neutral mb-1">
                  Quantidade de Cotas
                </label>
                <input
                  v-model="quantityStr"
                  type="text"
                  data-testid="input-asset-qty"
                  placeholder="Ex: 100"
                  class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white font-mono outline-none transition"
                />
              </div>
              <div>
                <label class="block text-xs font-semibold text-finance-neutral mb-1">
                  {{ isEditMode ? 'Preço Médio (R$)' : 'Preço Unitário Pago (R$)' }}
                </label>
                <input
                  v-model="priceStr"
                  type="text"
                  data-testid="input-asset-price"
                  placeholder="Ex: 35,50"
                  class="w-full bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white font-mono outline-none transition"
                />
              </div>
            </div>

            <div v-if="isEditMode" class="space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <label class="text-xs font-semibold text-finance-neutral">
                  Cotação / Preço Atual (R$)
                </label>
                <span
                  data-testid="badge-price-source"
                  class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border whitespace-nowrap"
                  :class="
                    priceSource === 'api' && canFetchApiQuote
                      ? 'bg-finance-pos/10 text-finance-pos border-finance-pos/30'
                      : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                  "
                >
                  <span
                    class="w-1.5 h-1.5 rounded-full"
                    :class="
                      priceSource === 'api' && canFetchApiQuote ? 'bg-finance-pos' : 'bg-amber-400'
                    "
                  />
                  {{
                    priceSource === 'api' && canFetchApiQuote
                      ? `Automático (API${priceSourceProvider ? ` • ${priceSourceProvider}` : ''})`
                      : 'Manual'
                  }}
                </span>
              </div>

              <div class="flex items-center gap-2">
                <input
                  v-model="currentPriceStr"
                  type="text"
                  data-testid="input-asset-current-price"
                  placeholder="Ex: 38,20"
                  class="flex-1 min-w-0 bg-background border border-border-subtle focus:border-accent-yellow rounded-lg px-3 py-2 text-xs text-white font-mono outline-none transition"
                  @input="handleCurrentPriceManualInput"
                />
                <button
                  v-if="canFetchApiQuote"
                  type="button"
                  data-testid="btn-fetch-asset-quote"
                  :disabled="isFetchingQuote"
                  class="px-3 py-2 rounded-lg bg-surface-hover hover:bg-[#2E2E36] border border-border-subtle hover:border-finance-invest/50 text-finance-invest text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50 cursor-pointer shrink-0"
                  @click="handleFetchQuoteFromApi"
                >
                  <AppIcon
                    name="refresh"
                    size="13"
                    :class="isFetchingQuote ? 'animate-spin' : ''"
                  />
                  <span>{{
                    isFetchingQuote
                      ? 'Buscando...'
                      : priceSource === 'api'
                        ? 'Atualizar'
                        : 'Usar API'
                  }}</span>
                </button>
              </div>

              <p v-if="quoteFeedback" class="text-[11px] text-amber-400 leading-snug">
                {{ quoteFeedback }}
              </p>
              <p
                v-else-if="priceSource === 'api' && canFetchApiQuote"
                class="text-[11px] text-[#71717A] leading-snug"
              >
                Cotação automática via {{ priceSourceProvider || 'API' }}<template v-if="formattedUpdatedAgo"> ({{ formattedUpdatedAgo }})</template>. Digitar um valor altera para Manual.
              </p>
              <p v-else-if="canFetchApiQuote" class="text-[11px] text-[#71717A] leading-snug">
                Valor manual — não será sobrescrito pela API. Clique em <strong class="text-[#A1A1AA]">Usar API</strong> para atualizar automaticamente.
              </p>
              <p v-else class="text-[11px] text-[#71717A] leading-snug">
                Esta classe de ativo utiliza atualização manual de cotação.
              </p>
            </div>

            <div class="pt-2 border-t border-border-subtle flex items-center justify-end gap-2.5">
              <button
                type="button"
                class="px-3.5 py-1.5 text-xs text-finance-neutral hover:text-white font-medium transition"
                @click="handleClose"
              >
                Cancelar
              </button>
              <button
                type="submit"
                data-testid="btn-submit-asset"
                class="px-4 py-2 rounded-lg bg-finance-invest hover:bg-[#0284C7] text-black font-bold text-xs transition transform active:scale-95 shadow-sm shadow-finance-invest/20"
              >
                {{ isEditMode ? 'Salvar Alterações' : 'Salvar Ativo' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
