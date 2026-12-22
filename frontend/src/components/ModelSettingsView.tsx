import React, { useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Save,
  Sliders,
  Sparkles,
  Wifi,
  Zap,
} from 'lucide-react'
import { ModelSettingsState, ModelSlotConfig } from '../types'
import { mindweaveApi } from '../api/client'

interface ModelSettingsViewProps {
  settings: ModelSettingsState
  onChangeSettings: (next: ModelSettingsState) => void
  onNotify: (msg: string) => void
}

const PROVIDER_PRESETS: {
  id: string
  name: string
  baseUrl: string
  chatModel: string
  extractModel: string
  embedModel: string
  embedDims: number
}[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-reasoner',
    extractModel: 'deepseek-chat',
    embedModel: 'text-embedding-v3',
    embedDims: 1024,
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    chatModel: 'gemini-2.5-pro',
    extractModel: 'gemini-2.5-flash',
    embedModel: 'text-embedding-004',
    embedDims: 768,
  },
  {
    id: 'qwen',
    name: '通义千问 DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    chatModel: 'qwen-max',
    extractModel: 'qwen-plus',
    embedModel: 'text-embedding-v3',
    embedDims: 1024,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4o',
    extractModel: 'gpt-4o-mini',
    embedModel: 'text-embedding-3-small',
    embedDims: 1536,
  },
  {
    id: 'ollama',
    name: 'Ollama / 自建兼容',
    baseUrl: 'http://127.0.0.1:11434/v1',
    chatModel: 'qwen2.5:14b',
    extractModel: 'qwen2.5:7b',
    embedModel: 'bge-m3',
    embedDims: 1024,
  },
]

type SlotKey = 'chatLlm' | 'extractLlm' | 'embedding' | 'multimodal'

export const ModelSettingsView: React.FC<ModelSettingsViewProps> = ({
  settings,
  onChangeSettings,
  onNotify,
}) => {
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({})
  const [slotDiagnostics, setSlotDiagnostics] = useState<
    Record<string, { ok: boolean; message: string }>
  >({})
  const [saving, setSaving] = useState(false)

  const updateSlot = (key: SlotKey, patch: Partial<ModelSlotConfig>) => {
    onChangeSettings({
      ...settings,
      [key]: { ...settings[key], ...patch },
    })
  }

  const applyPresetToSlot = (key: SlotKey, presetId: string) => {
    const p = PROVIDER_PRESETS.find((x) => x.id === presetId)
    if (!p) return
    if (key === 'embedding') {
      updateSlot(key, {
        provider: p.name,
        baseUrl: p.baseUrl,
        model: p.embedModel,
        dimensions: p.embedDims,
        lastTestStatus: 'idle',
      })
    } else if (key === 'extractLlm') {
      updateSlot(key, {
        provider: p.name,
        baseUrl: p.baseUrl,
        model: p.extractModel,
        lastTestStatus: 'idle',
      })
    } else {
      updateSlot(key, {
        provider: p.name,
        baseUrl: p.baseUrl,
        model: p.chatModel,
        lastTestStatus: 'idle',
      })
    }
    onNotify(`已套用「${p.name}」兼容接口模板，填入 API Key 即可使用`)
  }

  const testSlotConnection = async (key: SlotKey, label: string) => {
    updateSlot(key, { lastTestStatus: 'testing' })
    setSlotDiagnostics((d) => {
      const next = { ...d }
      delete next[key]
      return next
    })
    try {
      const res = await mindweaveApi.testModelSlot(key, settings[key])
      updateSlot(key, {
        lastTestStatus: res.ok ? 'ok' : 'error',
        lastLatencyMs: res.latencyMs,
      })
      setSlotDiagnostics((d) => ({
        ...d,
        [key]: { ok: res.ok, message: res.message },
      }))
      onNotify(`${label}：${res.ok ? '连通成功' : '连通失败（已显示详细诊断信息）'}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      updateSlot(key, { lastTestStatus: 'error' })
      setSlotDiagnostics((d) => ({
        ...d,
        [key]: { ok: false, message: `请求后端失败：${msg}` },
      }))
      onNotify(`测试请求失败：${msg}`)
    }
  }

  const handleSaveAll = async () => {
    setSaving(true)
    try {
      const saved = await mindweaveApi.saveModelSettings(settings)
      onChangeSettings(saved)
      onNotify('模型配置已保存并立即生效')
    } catch (err) {
      onNotify(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const renderSlotCard = (
    slotKey: SlotKey,
    title: string,
    subtitle: string,
    icon: React.ReactNode,
    badge: string,
    isEmbedding?: boolean,
    optionalToggle?: boolean
  ) => {
    const slot = settings[slotKey]
    const showKey = !!visibleKeys[slotKey]

    return (
      <div className="surface-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center shrink-0 mt-0.5">
              {icon}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold">{title}</h2>
                <span className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  {badge}
                </span>
                {slot.lastTestStatus === 'ok' && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    已连通 · {slot.lastLatencyMs}ms
                  </span>
                )}
                {slot.lastTestStatus === 'error' && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                    <AlertCircle className="w-3.5 h-3.5" />
                    未填 Key 或连接未通过
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                {subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <label
              className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none"
              title="内网/自建域名建议开启直连，绕过系统代理（如 Clash）"
            >
              <input
                type="checkbox"
                checked={!!slot.bypassProxy}
                onChange={(e) =>
                  updateSlot(slotKey, { bypassProxy: e.target.checked })
                }
                className="accent-[var(--brand)] cursor-pointer"
              />
              直连（绕过代理）
            </label>
            {optionalToggle && (
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={slot.enabled}
                  onChange={(e) => updateSlot(slotKey, { enabled: e.target.checked })}
                  className="accent-[var(--brand)] cursor-pointer"
                />
                启用
              </label>
            )}
            <button
              onClick={() => void testSlotConnection(slotKey, title)}
              disabled={(optionalToggle && !slot.enabled) || slot.lastTestStatus === 'testing'}
              className="px-2.5 py-1.5 rounded-xl border border-[var(--border-strong)] hover:border-[var(--brand)] disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              {slot.lastTestStatus === 'testing' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--brand)]" />
              ) : (
                <Wifi className="w-3.5 h-3.5 text-[var(--brand)]" />
              )}
              {slot.lastTestStatus === 'testing' ? '测试中…' : '测试连通'}
            </button>
          </div>
        </div>

        {/* Provider Quick Presets */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-[var(--text-muted)]">快速模板：</span>
          {PROVIDER_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => applyPresetToSlot(slotKey, p.id)}
              disabled={optionalToggle && !slot.enabled}
              className={`px-2 py-0.5 rounded-lg text-[11px] border transition cursor-pointer disabled:opacity-40 ${
                slot.provider === p.name
                  ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] font-medium'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>

        {/* Inputs Grid */}
        <div
          className={`grid grid-cols-1 md:grid-cols-2 gap-3 ${
            optionalToggle && !slot.enabled ? 'opacity-45 pointer-events-none' : ''
          }`}
        >
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[var(--text-secondary)]">
              API Base URL（支持任意 OpenAI 兼容端点 / 中转）
            </label>
            <input
              value={slot.baseUrl}
              onChange={(e) => updateSlot(slotKey, { baseUrl: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-[var(--brand)] font-mono-code text-xs outline-none"
              placeholder="https://api.example.com/v1"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[var(--text-secondary)]">
              API Key（仅存储于你的私有服务）
            </label>
            <div className="flex gap-1.5">
              <input
                type={showKey ? 'text' : 'password'}
                value={slot.apiKey}
                onChange={(e) => updateSlot(slotKey, { apiKey: e.target.value })}
                className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-[var(--brand)] font-mono-code text-xs outline-none"
                placeholder="sk-..."
              />
              <button
                onClick={() =>
                  setVisibleKeys((v) => ({ ...v, [slotKey]: !v[slotKey] }))
                }
                className="px-2.5 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="显示/隐藏 Key"
              >
                {showKey ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[var(--text-secondary)]">
              模型名称（Model ID）
            </label>
            <input
              value={slot.model}
              onChange={(e) => updateSlot(slotKey, { model: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-[var(--brand)] font-mono-code text-xs outline-none"
            />
          </div>

          {isEmbedding ? (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                向量维度（pgvector HNSW 索引维度）
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={slot.dimensions || 1024}
                  onChange={(e) =>
                    updateSlot(slotKey, { dimensions: Number(e.target.value) })
                  }
                  className="w-28 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-code text-xs outline-none"
                />
                <span className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  需与所选向量模型的输出维度保持一致
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)] flex justify-between">
                <span>采样温度（Temperature）</span>
                <span className="font-mono-code text-[var(--brand)]">
                  {slot.temperature ?? 0.3}
                </span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={slot.temperature ?? 0.3}
                onChange={(e) =>
                  updateSlot(slotKey, { temperature: Number(e.target.value) })
                }
                className="w-full mt-2 accent-[var(--brand)] cursor-pointer"
              />
            </div>
          )}
        </div>
        {/* Persistent Diagnostic Result Banner */}
        {slotDiagnostics[slotKey] && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs border leading-relaxed break-all ${
              slotDiagnostics[slotKey].ok
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300'
            }`}
          >
            <div className="font-semibold mb-0.5">
              {slotDiagnostics[slotKey].ok ? '✓ 连通测试通过' : '✕ 连通测试诊断详情'}
            </div>
            <div className="font-mono-code text-[11px] opacity-90">
              {slotDiagnostics[slotKey].message}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6 bg-[var(--bg-canvas)]">
      <div className="max-w-5xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight">
              模型与 AI 管道配置
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              支持分槽位自由配置任意 OpenAI 兼容模型（DeepSeek / Gemini / 通义千问 / OpenAI / 自建 vLLM / Ollama），保存后立即生效
            </p>
          </div>
          <button
            onClick={() => void handleSaveAll()}
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            {saving ? '保存中…' : '保存全部配置'}
          </button>
        </div>

        {/* Orchestration Policies */}
        <div className="surface-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs">
            <Sliders className="w-4 h-4 text-[var(--brand)]" />
            <span className="font-semibold">智能体协同策略</span>
          </div>
          <div className="flex flex-wrap items-center gap-5 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowMcpStructuredBypass}
                onChange={(e) =>
                  onChangeSettings({
                    ...settings,
                    allowMcpStructuredBypass: e.target.checked,
                  })
                }
                className="accent-[var(--brand)] cursor-pointer"
              />
              <span>
                开启 MCP 双通道（允许外部平台直接提交已提炼卡片，跳过二次 LLM 抽取）
              </span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoConflictCheck}
                onChange={(e) =>
                  onChangeSettings({
                    ...settings,
                    autoConflictCheck: e.target.checked,
                  })
                }
                className="accent-[var(--brand)] cursor-pointer"
              />
              <span>入库时自动检测认知冲突（CONTRADICTS）</span>
            </label>
          </div>
        </div>

        {/* 4 Model Slots */}
        {renderSlotCard(
          'chatLlm',
          '主力推理与关联问答模型（Chat / Graph-RAG）',
          '用于 Web 工作台多跳关联分析、跨书对比问答、子图一键创作大纲',
          <Sparkles className="w-4 h-4" />,
          '主力大脑'
        )}

        {renderSlotCard(
          'extractLlm',
          '轻量入库与图谱维护模型（Ingestion / Gardener）',
          '用于对话式原子拆解、长文档/PDF 结构化抽取、实体建连与图谱体检，建议配高性价比快速模型',
          <Zap className="w-4 h-4" />,
          '高频省费'
        )}

        {renderSlotCard(
          'embedding',
          '语义向量模型（Embedding）',
          '用于将知识卡片与文档切片向量化并存入 PostgreSQL pgvector HNSW 索引',
          <Layers className="w-4 h-4" />,
          '检索底座',
          true
        )}

        {renderSlotCard(
          'multimodal',
          '多模态扩展模型（书页拍照 OCR / 图表理解 / 音频）',
          '可选配置：支持上传书页照片、架构截图或音频转写后的自动知识提炼',
          <Cpu className="w-4 h-4" />,
          '多模态扩展',
          false,
          true
        )}
      </div>
    </div>
  )
}
