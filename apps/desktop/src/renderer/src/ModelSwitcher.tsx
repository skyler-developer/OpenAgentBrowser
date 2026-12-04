// The Agent composer's quick model switcher (ExecPlan 模型供应商目录 §5.1): a SearchableSelect
// restyled as a quiet panel control. The menu only lists models the user can actually run —
// built-in providers with a stored key plus custom endpoints (whose key is optional) — never the
// full pi catalog; the full catalog lives in the settings page behind the pinned footer action.

import { useMemo, useRef } from "react";
import type { CustomProviderConfig, ModelSelectionUpdate } from "../../shared/ipc";
import { resolveModelName, useModelCatalog } from "./ModelCatalogClient";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";

/** The model-selection slice of AppSettingsView the switcher reads and writes. */
export interface ModelSelectionView {
  selectedModel: { providerId: string; modelId: string };
  modelByProvider: Record<string, string>;
  customProviders: CustomProviderConfig[];
  hasApiKeys: Record<string, boolean>;
}

/** Option values pair provider and model ids; a newline separator never appears in either id. */
function optionValue(providerId: string, modelId: string): string {
  return `${providerId}\n${modelId}`;
}

export function ModelSwitcher({ id, view, onOpenSettings, onSave, onError }: {
  /** Stable element id, also the return-focus target after the settings overlay closes. */
  id: string;
  view: ModelSelectionView | null;
  /** Opens the settings overlay; receives the trigger so closing the overlay restores focus. */
  onOpenSettings: (trigger: HTMLElement | null) => void;
  /** Persists a new default selection; rejecting keeps the previous selection on screen. */
  onSave: (patch: ModelSelectionUpdate) => Promise<void>;
  /** Reports save failures (and clears a report of its own after a successful retry). */
  onError: (message: string) => void;
}) {
  const catalog = useModelCatalog();
  const reportedError = useRef(false);

  const options = useMemo<SearchableOption[]>(() => {
    if (!view) return [];
    const list: SearchableOption[] = [];
    const seen = new Set<string>();
    const push = (providerId: string, providerName: string, modelId: string, modelName: string, badge?: string) => {
      const value = optionValue(providerId, modelId);
      if (seen.has(value)) return;
      seen.add(value);
      list.push({
        value,
        label: modelName,
        description: providerName,
        keywords: `${providerId} ${providerName} ${modelId}`,
        ...(badge ? { badge } : {}),
        section: providerName,
      });
    };
    // Built-ins appear once the user has a key for them; the quick menu is not a catalog browser.
    for (const provider of catalog.providers) {
      if (view.hasApiKeys[provider.id] !== true) continue;
      for (const model of provider.models) push(provider.id, provider.name, model.id, model.name);
    }
    // Custom endpoints run without a key; their configured models are always listed.
    for (const provider of view.customProviders) {
      for (const model of provider.models) push(provider.id, provider.name, model.id, model.name || model.id, "自定义");
    }
    // The current default stays pickable even without a key, so the selection is never a mystery.
    const { providerId, modelId } = view.selectedModel;
    if (!seen.has(optionValue(providerId, modelId))) {
      const provider = catalog.providers.find((entry) => entry.id === providerId);
      const model = provider?.models.find((entry) => entry.id === modelId);
      if (provider && model) push(providerId, provider.name, modelId, model.name, "未设置 Key");
    }
    return list;
  }, [view, catalog.providers]);

  const choose = (value: string) => {
    if (!view) return;
    const split = value.indexOf("\n");
    const providerId = value.slice(0, split);
    const modelId = value.slice(split + 1);
    void onSave({
      selectedModel: { providerId, modelId },
      modelByProvider: { ...view.modelByProvider, [providerId]: modelId },
    }).then(() => {
      if (reportedError.current) {
        reportedError.current = false;
        onError("");
      }
    }, () => {
      // The saved selection never changed, so the old model stays on the trigger; retry = pick again.
      reportedError.current = true;
      onError("模型切换保存失败，当前模型未变更，请重试。");
    });
  };

  const selectedLabel = view ? resolveModelName(catalog.providers, view.customProviders, view.selectedModel) || "选择模型" : "选择模型";
  // A catalog failure still leaves custom endpoints pickable; only a missing settings view blocks.
  const status = !view ? "loading" : catalog.status === "error" && view.customProviders.length > 0 ? "ready" : catalog.status;

  return (
    <SearchableSelect
      id={id}
      className="model-switcher"
      forceUp
      value={view ? optionValue(view.selectedModel.providerId, view.selectedModel.modelId) : ""}
      selectedLabel={selectedLabel}
      options={options}
      onChange={choose}
      status={status}
      onRetry={catalog.retry}
      searchPlaceholder="搜索模型"
      emptyText="还没有可选模型，可先在设置中配置供应商 Key 或添加自定义端点"
      loadingText="正在读取模型…"
      note="用于之后发送的消息"
      footerLabel="管理供应商与 Key…"
      onFooterSelect={() => onOpenSettings(document.getElementById(id))}
    />
  );
}
