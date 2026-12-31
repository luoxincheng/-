import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { ApiRuntimeStatus, ToastItem } from '../types';

interface ApiModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (text: string, type?: ToastItem['type']) => void;
}

export const ApiModal: React.FC<ApiModalProps> = ({
  open,
  onClose,
  onNotify,
}) => {
  const [status, setStatus] = useState<ApiRuntimeStatus | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'skill'>('overview');
  const [skillPreview, setSkillPreview] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshStatus = async () => {
    const st = await window.api.getApiStatus();
    setStatus(st);
  };

  useEffect(() => {
    if (!open) return;
    refreshStatus();
    window.api.getApiSkillMarkdown().then(setSkillPreview).catch(() => {});
  }, [open]);

  if (!open) return null;

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(`已复制${label}`, 'success');
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      onNotify('复制失败，请重试', 'error');
    }
  };

  const handleToggleEnabled = async () => {
    if (!status || busy) return;
    setBusy(true);
    try {
      const next = await window.api.updateApiConfig({ enabled: !status.enabled });
      setStatus(next);
      onNotify(next?.running ? '已开启本地 AI 接口服务' : '已停止本地 AI 接口服务', 'info');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAuth = async () => {
    if (!status || busy) return;
    setBusy(true);
    try {
      const next = await window.api.updateApiConfig({
        requireAuth: !status.requireAuth,
      });
      setStatus(next);
      onNotify(
        next?.requireAuth ? '已开启 Bearer Token 鉴权保护' : '已切换为本机免密直连模式',
        'info'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRegenToken = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await window.api.updateApiConfig({ regenerateToken: true });
      setStatus(next);
      onNotify('已重新生成访问 Token', 'success');
    } finally {
      setBusy(false);
    }
  };

  const handleInstallLocalSkill = async () => {
    const res = await window.api.installLocalApiSkill();
    onNotify(res.message, res.ok ? 'success' : 'error');
  };

  const handleExportSkill = async () => {
    const res = await window.api.exportApiSkill();
    if (!res.canceled && res.ok) {
      onNotify(`已导出专属 Skill 至：${res.filePath}`, 'success');
    }
  };

  const baseUrl = status?.baseUrl || 'http://127.0.0.1:17890';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card api-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-wrap">
            <Bot size={16} color="var(--accent-primary)" />
            <span>AI 接口与专属 Skill（免 MCP 通用接入）</span>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="api-modal-tabs">
          <button
            type="button"
            className={`api-tab-btn ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            <Terminal size={13} />
            本地 HTTP API 与接入
          </button>
          <button
            type="button"
            className={`api-tab-btn ${activeTab === 'skill' ? 'active' : ''}`}
            onClick={() => setActiveTab('skill')}
          >
            <BookOpen size={13} />
            专属使用指南 Skill (SKILL.md)
          </button>
        </div>

        {activeTab === 'overview' && (
          <div className="api-modal-body">
            {/* 服务状态条 */}
            <div className="api-status-panel">
              <div className="api-status-left">
                <span
                  className={`api-status-dot ${
                    status?.running ? 'running' : 'stopped'
                  }`}
                />
                <div className="api-status-info">
                  <div className="api-status-title">
                    {status?.running ? '服务运行中（仅本机 127.0.0.1 可访问）' : '服务已停止'}
                  </div>
                  <div className="api-status-url">{baseUrl}</div>
                </div>
              </div>
              <button
                type="button"
                className={status?.running ? 'secondary-btn api-compact-btn' : 'primary-btn api-compact-btn'}
                disabled={busy}
                onClick={handleToggleEnabled}
              >
                {status?.running ? '停止服务' : '启动服务'}
              </button>
            </div>

            {status?.error && (
              <div className="api-error-banner">{status.error}</div>
            )}

            {/* 快捷一键复制区 */}
            <div className="api-section">
              <div className="api-section-label">
                一键接入任意大模型（OpenAI / Claude / Gemini / DeepSeek / Qwen / Dify / Coze / 本地 Agent）
              </div>
              <div className="api-quick-grid">
                <button
                  type="button"
                  className="api-copy-card"
                  onClick={async () => {
                    const text = await window.api.getApiPromptText();
                    await copyText('prompt', text, 'AI 接入提示词');
                  }}
                >
                  <div className="api-copy-card-head">
                    <Sparkles size={14} color="var(--accent-primary)" />
                    <span>复制 AI 接入提示词</span>
                    {copiedKey === 'prompt' ? <Check size={13} color="var(--accent-green)" /> : <Copy size={13} />}
                  </div>
                  <div className="api-copy-card-desc">
                    直接粘贴给任意 AI 对话/Agent，无需 MCP 立即学会操作本软件
                  </div>
                </button>

                <button
                  type="button"
                  className="api-copy-card"
                  onClick={() =>
                    copyText('openapi', `${baseUrl}/api/v1/openapi.json`, 'OpenAPI 地址')
                  }
                >
                  <div className="api-copy-card-head">
                    <Code2 size={14} color="var(--accent-left)" />
                    <span>复制 OpenAPI 3.1 地址</span>
                    {copiedKey === 'openapi' ? <Check size={13} color="var(--accent-green)" /> : <Copy size={13} />}
                  </div>
                  <div className="api-copy-card-desc">
                    {baseUrl}/api/v1/openapi.json（适配 GPTs / Dify / Coze）
                  </div>
                </button>

                <button
                  type="button"
                  className="api-copy-card"
                  onClick={async () => {
                    const text = await window.api.getApiToolsJson();
                    await copyText('tools', text, 'Function Calling Tools JSON');
                  }}
                >
                  <div className="api-copy-card-head">
                    <Terminal size={14} color="var(--accent-right)" />
                    <span>复制 Function Calling Tools</span>
                    {copiedKey === 'tools' ? <Check size={13} color="var(--accent-green)" /> : <Copy size={13} />}
                  </div>
                  <div className="api-copy-card-desc">
                    标准 tools 数组，配合 POST /api/v1/action 一行分发所有动作
                  </div>
                </button>

                <button
                  type="button"
                  className="api-copy-card"
                  onClick={async () => {
                    const text = await window.api.getApiSkillMarkdown();
                    await copyText('skill', text, '专属 SKILL.md');
                  }}
                >
                  <div className="api-copy-card-head">
                    <BookOpen size={14} color="var(--accent-green)" />
                    <span>复制专属 Skill 全文</span>
                    {copiedKey === 'skill' ? <Check size={13} color="var(--accent-green)" /> : <Copy size={13} />}
                  </div>
                  <div className="api-copy-card-desc">
                    标准 Agent Skill 规范，支持 GET {baseUrl}/api/v1/skill 自学习
                  </div>
                </button>
              </div>
            </div>

            {/* 可选鉴权配置 */}
            <div className="api-section">
              <div className="api-auth-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <KeyRound size={14} color="var(--text-secondary)" />
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>
                    接口鉴权（Bearer Token）
                  </span>
                </div>
                <label className="api-switch">
                  <input
                    type="checkbox"
                    checked={Boolean(status?.requireAuth)}
                    onChange={handleToggleAuth}
                    disabled={busy}
                  />
                  <span>{status?.requireAuth ? '已开启' : '本机免密'}</span>
                </label>
              </div>

              {status?.requireAuth && (
                <div className="api-token-box">
                  <code className="api-token-text">{status.token}</code>
                  <button
                    type="button"
                    className="icon-btn"
                    title="复制 Token"
                    onClick={() => copyText('token', status.token, 'Bearer Token')}
                  >
                    {copiedKey === 'token' ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="重新生成 Token"
                    onClick={handleRegenToken}
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'skill' && (
          <div className="api-modal-body">
            <div className="api-skill-actions">
              <button
                type="button"
                className="primary-btn api-compact-btn"
                onClick={handleInstallLocalSkill}
              >
                <Sparkles size={13} />
                一键安装到本机 AI Skills
              </button>
              <button
                type="button"
                className="secondary-btn api-compact-btn"
                onClick={handleExportSkill}
              >
                <Download size={13} />
                导出 SKILL.md
              </button>
              <button
                type="button"
                className="secondary-btn api-compact-btn"
                onClick={() => copyText('skill-tab', skillPreview, '专属 SKILL.md')}
              >
                {copiedKey === 'skill-tab' ? <Check size={13} /> : <Copy size={13} />}
                复制全文
              </button>
            </div>
            <pre className="api-skill-preview">{skillPreview}</pre>
          </div>
        )}

        <div className="modal-footer">
          <span className="api-footer-hint">
            发现文件：{status?.runtimeFile || 'api-runtime.json'}
          </span>
          <button className="secondary-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
