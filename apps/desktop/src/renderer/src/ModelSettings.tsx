import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AppSettingsUpdate, AppSettingsView, CustomProviderConfig, DiscoverModelsRequest, ModelCatalogProvider } from "../../shared/ipc";

import { CustomProviderDialog, type CustomProviderDraft } from "./CustomProviderDialog";
import { useModelCatalog } from "./ModelCatalogClient";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";
import { SettingRow } from "./SettingRow";

/** The draft the reworked page always fills in: the model-selection fields are required locally even
 * though the wire type keeps them optional (saves that omit them keep the stored selection). */
export type ModelSettingsDraft = AppSettingsUpdate & Required<Pick<AppSettingsUpdate, "selectedModel" | "modelByProvider" | "customProviders">>;

/** One model row in a provider's list, normalized across built-in catalog and custom config. */
type ModelOption = {
  id: string;
  name: string;
  reasoning: boolean;
  image: boolean;
  contextWindow: number;
};

// Popular providers are only an ordering hint inside the searchable dropdown; the full catalog is
// never filtered by it.
const COMMON_PROVIDER_IDS = ["deepseek", "openai", "anthropic", "google", "openrouter", "xai", "moonshotai", "zai", "minimax", "qwen-token-plan"];

function formatContext(windowTokens: number): string {
  if (windowTokens >= 1_000_000 && windowTokens % 1_000_000 === 0) return `${windowTokens / 1_000_000}M 上下文`;
  if (windowTokens >= 1_000) return `${Math.round(windowTokens / 1000)}K 上下文`;
  return `${windowTokens} 上下文`;
}

function customModels(provider: CustomProviderConfig): ModelOption[] {
  // Defaults mirror agent-core's registration fallbacks (128000 / 16384 / text-only).
  return provider.models.map((model) => ({
    id: model.id,
    name: model.name || model.id,
    reasoning: false,
    image: (model.input ?? ["text"]).includes("image"),
    contextWindow: model.contextWindow ?? 128000,
  }));
}

/** Fresh ids for new custom providers: custom-<slug>, deduplicated against existing ids. Must match
 * the main process's ^custom(-[a-z0-9][a-z0-9-]{0,38})?$ check. */
function nextCustomProviderId(name: string, existing: ReadonlySet<string>): string {
  const base = name.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "provider";
  let candidate = `custom-${base}`;
  let suffix = 2;
  while (existing.has(candidate)) {
    const tail = `-${suffix++}`;
    candidate = `custom-${base.slice(0, 39 - tail.length)}${tail}`;
  }
  return candidate;
}

export function ModelSettings({ view, draft, updateDraft, onViewPatch }: {
  view: AppSettingsView;
  draft: ModelSettingsDraft;
  updateDraft: (patch: Partial<AppSettingsUpdate>, saveImmediately?: boolean) => void;
  /** Reflects key storage changes made here into the page-level view state. */
  onViewPatch: (patch: Partial<AppSettingsView>) => void;
}) {
  const catalog = useModelCatalog();
  const providerId = draft.selectedModel.providerId;
  const customProvider = draft.customProviders.find((provider) => provider.id === providerId) ?? null;
  const catalogProvider = catalog.providers.find((provider) => provider.id === providerId) ?? null;
  const models: ModelOption[] = customProvider
    ? customModels(customProvider)
    : catalogProvider
      ? catalogProvider.models.map((model) => ({ id: model.id, name: model.name, reasoning: model.reasoning, image: model.input.includes("image"), contextWindow: model.contextWindow }))
      : [];

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [keyVisible, setKeyVisible] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyNotice, setKeyNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; providerId: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState("");
  const dialogRefReturn = useRef<HTMLElement | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);

  const keyValue = keyDrafts[providerId] ?? "";
  const hasKey = view.hasApiKeys[providerId] === true;
  const keyChainUnavailable = !view.keyStorageAvailable;

  useEffect(() => {
    if (confirmDelete) cancelDeleteRef.current?.focus({ preventScroll: true });
  }, [confirmDelete]);

  const setKeyValue = (value: string) => setKeyDrafts((current) => ({ ...current, [providerId]: value }));

  const providerOptions = (): SearchableOption[] => {
    const withKey = catalog.providers.filter((provider) => view.hasApiKeys[provider.id] === true);
    const withKeyIds = new Set(withKey.map((provider) => provider.id));
    const common = COMMON_PROVIDER_IDS
      .map((id) => catalog.providers.find((provider) => provider.id === id))
      .filter((provider): provider is ModelCatalogProvider => provider !== undefined && !withKeyIds.has(provider.id));
    const commonIds = new Set(common.map((provider) => provider.id));
    const rest = catalog.providers.filter((provider) => !withKeyIds.has(provider.id) && !commonIds.has(provider.id));
    const options: SearchableOption[] = [];
    if (withKey.length) {
      for (const provider of withKey) options.push({ value: provider.id, label: provider.name, description: "已保存 Key", keywords: provider.id, badge: "已配置", section: "已配置" });
    }
    if (common.length) {
      for (const provider of common) options.push({ value: provider.id, label: provider.name, description: `${provider.models.length} 个模型`, keywords: provider.id, badge: "常用", section: "常用" });
    }
    if (rest.length) {
      for (const provider of rest) options.push({ value: provider.id, label: provider.name, description: `${provider.models.length} 个模型`, keywords: provider.id, section: "全部" });
    }
    for (const provider of draft.customProviders) {
      options.push({
        value: provider.id,
        label: provider.name,
        description: `${provider.models.length} 个模型`,
        keywords: `${provider.id} ${provider.baseUrl} custom 自定义`,
        badge: view.hasApiKeys[provider.id] === true ? "自定义 · 已配置" : "自定义",
        section: "自定义",
      });
    }
    return options;
  };

  const modelOptions = (): SearchableOption[] => models.map((model) => {
    const tags = [model.reasoning ? "推理" : "", model.image ? "图像输入" : ""].filter(Boolean).join(" · ");
    return {
      value: model.id,
      label: model.name,
      description: tags ? `${model.id} · ${tags}` : model.id,
      keywords: `${model.id} ${tags}`,
      meta: formatContext(model.contextWindow),
    };
  });

  const modelsForProvider = (id: string): ModelOption[] => {
    const custom = draft.customProviders.find((provider) => provider.id === id);
    if (custom) return customModels(custom);
    const builtIn = catalog.providers.find((provider) => provider.id === id);
    return builtIn
      ? builtIn.models.map((model) => ({ id: model.id, name: model.name, reasoning: model.reasoning, image: model.input.includes("image"), contextWindow: model.contextWindow }))
      : [];
  };

  // Switching providers restores the last model chosen there (modelByProvider) or falls back to the
  // first model; the selection is only complete once provider and model are both valid.
  const changeProvider = (nextProviderId: string) => {
    setProviderNotice("");
    const candidates = modelsForProvider(nextProviderId);
    if (candidates.length === 0) {
      setProviderNotice("该供应商暂无可用模型，请先在自定义供应商设置中添加模型。");
      return;
    }
    const remembered = draft.modelByProvider[nextProviderId];
    const modelId = remembered !== undefined && candidates.some((model) => model.id === remembered) ? remembered : candidates[0]!.id;
    updateDraft({
      selectedModel: { providerId: nextProviderId, modelId },
      modelByProvider: { ...draft.modelByProvider, [nextProviderId]: modelId },
    }, true);
  };

  const changeModel = (modelId: string) => {
    setProviderNotice("");
    updateDraft({
      selectedModel: { providerId, modelId },
      modelByProvider: { ...draft.modelByProvider, [providerId]: modelId },
    }, true);
  };

  const applyKeyState = (id: string, stored: boolean) => {
    const hasApiKeys = { ...view.hasApiKeys };
    if (stored) hasApiKeys[id] = true;
    else delete hasApiKeys[id];
    onViewPatch({
      hasApiKeys,
      hasApiKey: draft.selectedModel.providerId === id ? stored : view.hasApiKey,
    });
  };

  const saveKey = async (id: string, value: string) => {
    setKeyBusy(true);
    setKeyNotice(null);
    let stored = false;
    try {
      ({ stored } = await window.piBrowser.settings.setApiKey(id, value));
    } catch {
      setKeyNotice({ tone: "error", text: "保存 Key 失败，请重试。输入已保留。" });
      setKeyBusy(false);
      return;
    }
    if (stored) {
      setKeyDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
      setKeyVisible(false);
      // Saving a key never verifies it against the provider; only an actual task does.
      setKeyNotice({ tone: "success", text: "Key 已加密保存（尚未向提供商验证）。" });
      applyKeyState(id, true);
    } else {
      setKeyNotice({ tone: "error", text: "系统钥匙串不可用，Key 未保存。" });
    }
    setKeyBusy(false);
  };

  const clearKey = async (id: string) => {
    setKeyBusy(true);
    setKeyNotice(null);
    try {
      await window.piBrowser.settings.clearApiKey(id);
      setKeyDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
      setKeyNotice({ tone: "success", text: "Key 已清除。使用该供应商前需要重新填写。" });
      applyKeyState(id, false);
    } catch {
      setKeyNotice({ tone: "error", text: "清除 Key 失败，请重试。" });
    }
    setKeyBusy(false);
  };

  const openAddDialog = (returnFocus: HTMLElement | null) => {
    dialogRefReturn.current = returnFocus;
    setDialog({ mode: "add" });
  };

  const openEditDialog = (returnFocus: HTMLElement | null, id: string) => {
    dialogRefReturn.current = returnFocus;
    setDialog({ mode: "edit", providerId: id });
  };

  const closeDialog = () => setDialog(null);

  const saveDialog = (input: CustomProviderDraft) => {
    const providers = draft.customProviders.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model })) }));
    let id: string;
    if (dialog?.mode === "edit") {
      id = dialog.providerId;
      const index = providers.findIndex((provider) => provider.id === id);
      if (index < 0) return;
      providers[index] = { ...providers[index]!, name: input.name, baseUrl: input.baseUrl, api: input.api, ...(input.authStyle ? { authStyle: input.authStyle } : {}), models: input.models };
    } else {
      id = nextCustomProviderId(input.name, new Set(providers.map((provider) => provider.id)));
      providers.push({ id, name: input.name, baseUrl: input.baseUrl, api: input.api, ...(input.authStyle ? { authStyle: input.authStyle } : {}), models: input.models });
    }
    const patch: Partial<AppSettingsUpdate> = { customProviders: providers };
    if (dialog?.mode === "add") {
      // A freshly added provider becomes the selection so the next step (model/key) is on screen.
      patch.selectedModel = { providerId: id, modelId: input.models[0]!.id };
      patch.modelByProvider = { ...draft.modelByProvider, [id]: input.models[0]!.id };
    } else if (draft.selectedModel.providerId === id) {
      const modelId = draft.selectedModel.modelId;
      if (!input.models.some((model) => model.id === modelId)) {
        patch.selectedModel = { providerId: id, modelId: input.models[0]!.id };
        patch.modelByProvider = { ...draft.modelByProvider, [id]: input.models[0]!.id };
      }
    }
    updateDraft(patch, true);
    setDialog(null);
    if (input.key) void saveKey(id, input.key);
  };

  const requestDeleteProvider = (id: string) => {
    // Deleting the default would leave an invalid selection; the user must switch away first.
    if (draft.selectedModel.providerId === id) {
      setProviderNotice("该供应商是当前默认模型，请先切换到其他供应商再删除。");
      return;
    }
    setProviderNotice("");
    setConfirmDelete(id);
  };

  const deleteProvider = async (id: string) => {
    const modelByProvider = { ...draft.modelByProvider };
    delete modelByProvider[id];
    updateDraft({
      customProviders: draft.customProviders.filter((provider) => provider.id !== id),
      modelByProvider,
    }, true);
    setConfirmDelete(null);
    // The provider's key slot goes away with it; keeping a stale secret would be misleading.
    try {
      await window.piBrowser.settings.clearApiKey(id);
      const hasApiKeys = { ...view.hasApiKeys };
      delete hasApiKeys[id];
      onViewPatch({ hasApiKeys });
    } catch {
      setProviderNotice("供应商已删除，但其 Key 清除失败。可重新添加供应商后再次清除。");
    }
    setKeyDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
  };

  const onKeyInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && keyValue.trim() && !keyBusy && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void saveKey(providerId, keyValue.trim());
    }
  };

  const keyDescription = keyChainUnavailable
    ? "系统钥匙串不可用：Key 无法加密保存。仅 DeepSeek 支持开发环境变量回退，其他供应商需先恢复钥匙串。"
    : customProvider
      ? "Key 只用于该自定义端点，本地服务可以不填。保存不会向端点发起验证请求。"
      : "Key 由系统钥匙串加密保存，只用于该供应商。输入新 Key 会替换已有 Key；保存不会向供应商发起验证请求。";

  const selectedModelLabel = models.find((model) => model.id === draft.selectedModel.modelId)?.name ?? draft.selectedModel.modelId;
  const selectedProviderLabel = customProvider?.name ?? catalogProvider?.name ?? providerId;

  return (
    <section className="settings-group" aria-labelledby="settings-model-group">
      <div className="settings-group-heading"><h4 id="settings-model-group">模型与 API</h4><p>模型请求直接从本机发往所选供应商，不经过项目服务器。供应商和模型共同构成新对话的默认模型。</p></div>
      <SettingRow id="settings-provider" title="供应商" description="从内置目录选择（可搜索），或接入 OpenAI / Anthropic 兼容的自定义端点。">
        <SearchableSelect
          id="settings-provider"
          describedBy="settings-provider-description"
          value={providerId}
          selectedLabel={selectedProviderLabel}
          options={providerOptions()}
          onChange={changeProvider}
          searchPlaceholder="搜索供应商"
          emptyText="没有匹配的供应商"
          loadingText="正在加载供应商目录…"
          status={catalog.status}
          onRetry={catalog.retry}
          footerLabel="添加自定义供应商…"
          onFooterSelect={() => openAddDialog(document.getElementById("settings-provider"))}
        />
      </SettingRow>
      <SettingRow id="settings-model" title="模型" description={customProvider ? "该供应商的模型列表，在下方「自定义供应商」中维护。" : "支持按名称或 ID 搜索；行内显示推理、图像输入与上下文长度。"}>
        <SearchableSelect
          id="settings-model"
          describedBy="settings-model-description"
          value={draft.selectedModel.modelId}
          selectedLabel={selectedModelLabel}
          options={modelOptions()}
          onChange={changeModel}
          searchPlaceholder="搜索模型"
          emptyText="无匹配模型（已保存的选择不变）"
          loadingText="正在加载模型列表…"
          status={catalog.status === "ready" || customProvider ? "ready" : catalog.status}
          onRetry={catalog.retry}
          disabled={models.length === 0}
        />
      </SettingRow>
      <SettingRow
        id="settings-api-key"
        title="API Key"
        badge={<span className={`settings-badge ${keyChainUnavailable ? "warn" : hasKey ? "ok" : "warn"}`}>{keyChainUnavailable ? "钥匙串不可用" : hasKey ? "已设置" : "未设置"}</span>}
        description={keyDescription}
        stacked
      >
        <div className="settings-key-editor">
          <div className="settings-secret-field">
            <input
              id="settings-api-key"
              aria-describedby="settings-api-key-description"
              type={keyVisible ? "text" : "password"}
              autoComplete="off"
              value={keyValue}
              onChange={(event) => setKeyValue(event.target.value)}
              onKeyDown={onKeyInputKeyDown}
              placeholder={hasKey ? "输入新 Key 以替换（已保存的 Key 不会回显）" : customProvider ? "可选，本地端点可留空" : "sk-…"}
            />
            <button type="button" className="settings-icon-button" aria-label={keyVisible ? "隐藏 API Key" : "显示 API Key"} aria-pressed={keyVisible} title={keyVisible ? "隐藏 Key" : "显示 Key"} onClick={() => setKeyVisible((visible) => !visible)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {keyVisible
                  ? <><path d="m4 4 16 16M10 6.2c.6-.1 1.3-.2 2-.2 6 0 9.5 6 9.5 6a17 17 0 0 1-2.2 2.8M6.2 7.3A16 16 0 0 0 2.5 12s3.5 6 9.5 6c1.4 0 2.6-.3 3.7-.8M9.8 9.8a3 3 0 0 0 4.4 4.4" /></>
                  : <><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></>}
              </svg>
            </button>
          </div>
          <button type="button" className="settings-button primary" onClick={() => void saveKey(providerId, keyValue.trim())} disabled={!keyValue.trim() || keyBusy}>{keyBusy ? "正在保存…" : "保存 Key"}</button>
          {hasKey ? <button type="button" className="settings-button danger" onClick={() => void clearKey(providerId)} disabled={keyBusy}>清除 Key</button> : null}
        </div>
        {keyNotice ? <p className={`settings-notice ${keyNotice.tone}`} role={keyNotice.tone === "error" ? "alert" : "status"}>{keyNotice.text}</p> : null}
      </SettingRow>

      <div className="settings-subsection" data-setting-row="settings-custom-providers" id="settings-custom-providers" tabIndex={-1}>
        <div className="settings-subsection-heading">
          <h5 id="settings-custom-providers-heading">自定义供应商</h5>
          <button type="button" className="settings-button" onClick={(event) => openAddDialog(event.currentTarget)}>添加自定义供应商…</button>
        </div>
        <p className="setting-description">接入任意 OpenAI Chat Completions 或 Anthropic Messages 兼容端点；可自动获取模型列表，也可手动维护。</p>
        {draft.customProviders.length ? (
          <div className="settings-custom-provider-list">
            {draft.customProviders.map((provider) => (
              <div key={provider.id} className="settings-custom-provider-row">
                <div className="settings-custom-provider-copy">
                  <strong>{provider.name}{draft.selectedModel.providerId === provider.id ? <span className="settings-chip">当前默认</span> : null}</strong>
                  <span>{provider.baseUrl} · {provider.api === "anthropic-messages" ? "Anthropic Messages" : "OpenAI Completions"} · {provider.models.length} 个模型{view.hasApiKeys[provider.id] === true ? " · Key 已设置" : " · 未设置 Key"}</span>
                </div>
                <div className="settings-custom-provider-actions">
                  <button type="button" className="settings-button" onClick={(event) => openEditDialog(event.currentTarget, provider.id)} aria-label={`编辑自定义供应商 ${provider.name}`}>编辑</button>
                  <button type="button" className="settings-button danger" onClick={() => requestDeleteProvider(provider.id)} aria-label={`删除自定义供应商 ${provider.name}`}>删除</button>
                </div>
                {confirmDelete === provider.id ? (
                  <div
                    className="settings-confirm"
                    role="group"
                    aria-labelledby="settings-delete-provider-title"
                    onKeyDown={(event) => {
                      // Consume Escape so the settings surface behind does not close with the dialog.
                      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.stopPropagation();
                        setConfirmDelete(null);
                        (event.currentTarget as HTMLDivElement).closest(".settings-custom-provider-row")?.querySelector<HTMLElement>(".settings-custom-provider-actions .danger")?.focus({ preventScroll: true });
                      }
                    }}
                  >
                    <p id="settings-delete-provider-title"><strong>确定删除「{provider.name}」？</strong><br />其 API Key 会一并删除；正在运行的任务不受影响，但历史对话将无法继续使用该供应商的模型。此操作无法撤销。</p>
                    <div className="settings-confirm-actions">
                      <button ref={cancelDeleteRef} type="button" className="settings-button" onClick={() => setConfirmDelete(null)}>取消</button>
                      <button type="button" className="settings-button danger-filled" onClick={() => void deleteProvider(provider.id)}>确认删除</button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : <p className="setting-description">还没有自定义供应商。</p>}
        {providerNotice ? <p className="settings-notice error" role="alert">{providerNotice}</p> : null}
      </div>

      {dialog ? (
        <CustomProviderDialog
          provider={dialog.mode === "edit" ? draft.customProviders.find((provider) => provider.id === dialog.providerId) ?? null : null}
          hasKey={dialog.mode === "edit" ? view.hasApiKeys[dialog.providerId] === true : false}
          openerLabel={dialog.mode === "edit" ? "编辑自定义供应商" : "添加自定义供应商"}
          returnFocusRef={dialogRefReturn}
          onDiscover={(request: DiscoverModelsRequest) => window.piBrowser.settings.discoverModels(request)}
          onCancel={closeDialog}
          onSave={saveDialog}
        />
      ) : null}
    </section>
  );
}
