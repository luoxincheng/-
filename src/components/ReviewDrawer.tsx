import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Crosshair,
  Download,
  FileCode2,
  Image as ImageIcon,
  MessageSquarePlus,
  Pencil,
  Plus,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  CompareGroup,
  DockPosition,
  ReviewPin,
  ReviewSeverity,
  ReviewStatus,
  ReviewTarget,
} from '../types';
import {
  getGroupReview,
  SEVERITY_META,
  STATUS_META,
  TEAM_TAG_TEMPLATES,
} from '../reviewConstants';

interface ReviewDrawerProps {
  open: boolean;
  dockPosition: DockPosition;
  group: CompareGroup | undefined;
  groupIndex: number;
  totalGroups: number;
  hasBothImages: boolean;
  annotationTarget: ReviewTarget;
  customTags: string[];
  selectedPinId: string | null;
  onClose: () => void;
  onChangeAnnotationTarget: (target: ReviewTarget) => void;
  onChangeCustomTags: (tags: string[]) => void;
  onStartAddPin: (target?: ReviewTarget) => void;
  onChangeStatus: (status: ReviewStatus) => void;
  onFocusPin: (pin: ReviewPin) => void;
  onToggleResolvePin: (pinId: string) => void;
  onUpdatePin: (
    pinId: string,
    patch: Partial<
      Pick<
        ReviewPin,
        'text' | 'severity' | 'tags' | 'resolved' | 'target' | 'aiGenerated'
      >
    >
  ) => void;
  onDeletePin: (pinId: string) => void;
  onCopyChecklist: (scope: 'current' | 'all') => void;
  onExportFeedbackPng: (scope: 'current' | 'all') => void;
  onExportHtmlReport: () => void;
}

export const ReviewDrawer: React.FC<ReviewDrawerProps> = ({
  open,
  dockPosition,
  group,
  groupIndex,
  totalGroups,
  hasBothImages,
  annotationTarget,
  customTags,
  selectedPinId,
  onClose,
  onChangeAnnotationTarget,
  onChangeCustomTags,
  onStartAddPin,
  onChangeStatus,
  onFocusPin,
  onToggleResolvePin,
  onUpdatePin,
  onDeletePin,
  onCopyChecklist,
  onExportFeedbackPng,
  onExportHtmlReport,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'open' | 'resolved'>('all');
  const [targetFilter, setTargetFilter] = useState<'all' | ReviewTarget>('all');
  const [editingPinId, setEditingPinId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftSeverity, setDraftSeverity] = useState<ReviewSeverity>('major');
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [draftTarget, setDraftTarget] = useState<ReviewTarget>('left');

  // 自定义团队标签库管理展开态
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [newTagInput, setNewTagInput] = useState('');
  const importTagFileRef = useRef<HTMLInputElement | null>(null);

  const review = getGroupReview(group);
  const pins = review.pins;

  const openCount = useMemo(() => pins.filter((p) => !p.resolved).length, [pins]);
  const resolvedCount = pins.length - openCount;
  const leftPinCount = useMemo(
    () => pins.filter((p) => (p.target || 'left') === 'left').length,
    [pins]
  );
  const rightPinCount = useMemo(
    () => pins.filter((p) => p.target === 'right').length,
    [pins]
  );

  const filteredPins = useMemo(() => {
    return pins.filter((p) => {
      if (filterMode === 'open' && p.resolved) return false;
      if (filterMode === 'resolved' && !p.resolved) return false;
      if (hasBothImages && targetFilter !== 'all') {
        const pt: ReviewTarget = p.target || 'left';
        if (pt !== targetFilter) return false;
      }
      return true;
    });
  }, [filterMode, hasBothImages, pins, targetFilter]);

  if (!open) return null;

  const drawerSide: 'left' | 'right' = dockPosition === 'right' ? 'left' : 'right';
  const groupTitle = group?.name?.trim() || `第 ${groupIndex + 1} 组`;

  const beginEdit = (pin: ReviewPin) => {
    setEditingPinId(pin.id);
    setDraftText(pin.text);
    setDraftSeverity(pin.severity);
    setDraftTags([...pin.tags]);
    setDraftTarget(pin.target || 'left');
  };

  const commitEdit = (pinId: string) => {
    onUpdatePin(pinId, {
      text: draftText.trim(),
      severity: draftSeverity,
      tags: draftTags,
      target: draftTarget,
      aiGenerated: false,
    });
    setEditingPinId(null);
  };

  const toggleDraftTag = (tag: string) => {
    setDraftTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleAddCustomTag = () => {
    const t = newTagInput.trim();
    if (!t) return;
    if (!customTags.includes(t)) {
      onChangeCustomTags([...customTags, t]);
    }
    setNewTagInput('');
  };

  const handleExportTagsJson = () => {
    const blob = new Blob(
      [JSON.stringify({ app: 'LumenDiff', reviewTags: customTags }, null, 2)],
      { type: 'application/json;charset=utf-8' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lumendiff-team-tags.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportTagsFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.reviewTags)
          ? parsed.reviewTags
          : [];
        const clean = list
          .filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x: string) => x.trim());
        if (clean.length > 0) {
          onChangeCustomTags(Array.from(new Set(clean)));
        }
      } catch {
        // ignore invalid json
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  return (
    <aside
      className={`review-drawer side-${drawerSide}`}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* 头部 */}
      <div className="review-drawer-head">
        <div className="review-drawer-title-row">
          <span className="review-drawer-title">{groupTitle} · 美术反馈</span>
          <span className="review-drawer-stat">
            {openCount} 待改 / {pins.length} 总计
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className={`icon-btn ${tagManagerOpen ? 'active' : ''}`}
            onClick={() => setTagManagerOpen((prev) => !prev)}
            title="自定义团队审核标签库（支持岗位模板与导入导出）"
          >
            <Tag size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            title="收起反馈面板"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 自定义团队审核标签库管理器（按需展开） */}
      {tagManagerOpen && (
        <div className="team-tags-panel">
          <div className="team-tags-head">
            <span>团队审核标签库</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className="review-card-icon-btn"
                title="导入团队标签 JSON"
                onClick={() => importTagFileRef.current?.click()}
              >
                <Upload size={12} />
              </button>
              <button
                type="button"
                className="review-card-icon-btn"
                title="导出当前标签库 JSON 给团队共享"
                onClick={handleExportTagsJson}
              >
                <Download size={12} />
              </button>
              <input
                ref={importTagFileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={handleImportTagsFile}
              />
            </div>
          </div>

          <div className="team-template-row">
            {TEAM_TAG_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="team-tpl-btn"
                onClick={() => onChangeCustomTags([...tpl.tags])}
              >
                {tpl.name}
              </button>
            ))}
          </div>

          <div className="team-tags-list">
            {customTags.map((tag) => (
              <span key={tag} className="team-tag-editable">
                <span>{tag}</span>
                <button
                  type="button"
                  onClick={() =>
                    onChangeCustomTags(customTags.filter((t) => t !== tag))
                  }
                  title="移除标签"
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>

          <div className="team-tag-add-row">
            <input
              value={newTagInput}
              placeholder="新增自定义标签..."
              maxLength={16}
              onChange={(e) => setNewTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomTag();
                }
              }}
            />
            <button
              type="button"
              className="review-save-mini-btn"
              onClick={handleAddCustomTag}
            >
              <Plus size={12} />
            </button>
          </div>
        </div>
      )}

      {/* 整组审核结论三选一胶囊 */}
      <div className="review-verdict-section">
        <div className="review-verdict-bar">
          {(['approved', 'changes_requested', 'pending'] as ReviewStatus[]).map(
            (st) => {
              const meta = STATUS_META[st];
              const active = review.status === st;
              return (
                <button
                  key={st}
                  type="button"
                  className={`verdict-pill ${st} ${active ? 'active' : ''}`}
                  onClick={() => onChangeStatus(st)}
                >
                  <span>{meta.emoji}</span>
                  <span>{meta.label}</span>
                </button>
              );
            }
          )}
        </div>

        {/* 当画布同时有两张图时，支持单独针对图 1 / 图 2 配置和筛选反馈 */}
        {hasBothImages && (
          <div className="review-target-bar">
            <span className="review-target-label">归属图层</span>
            <div className="review-target-pills">
              <button
                type="button"
                className={`target-filter-pill ${targetFilter === 'all' ? 'active' : ''}`}
                onClick={() => setTargetFilter('all')}
              >
                全部 ({pins.length})
              </button>
              <button
                type="button"
                className={`target-filter-pill left ${
                  targetFilter === 'left' ? 'active' : ''
                }`}
                onClick={() => {
                  setTargetFilter('left');
                  onChangeAnnotationTarget('left');
                }}
              >
                图1 ({leftPinCount})
              </button>
              <button
                type="button"
                className={`target-filter-pill right ${
                  targetFilter === 'right' ? 'active' : ''
                }`}
                onClick={() => {
                  setTargetFilter('right');
                  onChangeAnnotationTarget('right');
                }}
              >
                图2 ({rightPinCount})
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 过滤 + 快速落图钉栏 */}
      <div className="review-filter-bar">
        <div className="review-filter-tabs">
          <button
            type="button"
            className={`review-filter-tab ${filterMode === 'all' ? 'active' : ''}`}
            onClick={() => setFilterMode('all')}
          >
            全部 ({pins.length})
          </button>
          <button
            type="button"
            className={`review-filter-tab ${filterMode === 'open' ? 'active' : ''}`}
            onClick={() => setFilterMode('open')}
          >
            待改 ({openCount})
          </button>
          <button
            type="button"
            className={`review-filter-tab ${filterMode === 'resolved' ? 'active' : ''}`}
            onClick={() => setFilterMode('resolved')}
          >
            已解 ({resolvedCount})
          </button>
        </div>

        <button
          type="button"
          className="review-add-pin-btn"
          onClick={() =>
            onStartAddPin(
              hasBothImages && targetFilter !== 'all'
                ? targetFilter
                : annotationTarget
            )
          }
          title={
            hasBothImages
              ? `向 ${
                  (targetFilter !== 'all' ? targetFilter : annotationTarget) === 'right'
                    ? '图 2 (右)'
                    : '图 1 (左)'
                } 落图钉`
              : '切换至图钉工具并在画布任意位置点击添加反馈'
          }
        >
          <MessageSquarePlus size={12} />
          {hasBothImages
            ? `标${
                (targetFilter !== 'all' ? targetFilter : annotationTarget) === 'right'
                  ? '图2'
                  : '图1'
              }`
            : '落图钉'}
        </button>
      </div>

      {/* 反馈图钉清单 */}
      <div className="review-pin-list">
        {filteredPins.length === 0 ? (
          <div className="review-empty">
            <Crosshair size={22} strokeWidth={1.6} />
            <div>
              {pins.length === 0
                ? '点击上方“落图钉”或开启画布“批注”，在任意细节处标记修改意见'
                : '当前筛选条件下没有反馈项'}
            </div>
            {review.strokes.length > 0 && (
              <div className="review-stroke-note">
                当前组已绘制 {review.strokes.length} 笔无损红笔涂鸦
              </div>
            )}
          </div>
        ) : (
          filteredPins.map((pin) => {
            const sev = SEVERITY_META[pin.severity] || SEVERITY_META.major;
            const isSelected = pin.id === selectedPinId;
            const isEditing = pin.id === editingPinId;
            const pinTarget: ReviewTarget = pin.target || 'left';

            return (
              <div
                key={pin.id}
                className={`review-pin-card ${isSelected ? 'selected' : ''} ${
                  pin.resolved ? 'resolved' : ''
                } ${pin.aiGenerated ? 'ai-draft' : ''}`}
                onClick={() => {
                  if (!isEditing) onFocusPin(pin);
                }}
              >
                <div className="review-pin-card-head">
                  <div className="review-pin-card-left">
                    <span
                      className="review-pin-num"
                      style={{
                        background: pin.resolved ? 'var(--accent-green)' : sev.color,
                      }}
                    >
                      {pin.resolved ? <Check size={11} strokeWidth={3} /> : pin.number}
                    </span>
                    {hasBothImages && (
                      <span className={`pin-target-badge ${pinTarget}`}>
                        {pinTarget === 'right' ? '图2' : '图1'}
                      </span>
                    )}
                    <span
                      className="review-sev-badge"
                      style={{
                        color: pin.resolved ? 'var(--accent-green)' : sev.color,
                        background: pin.resolved
                          ? 'rgba(34, 197, 94, 0.14)'
                          : sev.bg,
                      }}
                    >
                      {pin.resolved ? '已解' : sev.short}
                    </span>
                    {pin.aiGenerated && (
                      <span className="pin-ai-badge" title="AI 预审生成的草稿意见">
                        <Sparkles size={10} />
                        AI
                      </span>
                    )}
                  </div>

                  <div
                    className="review-pin-card-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {pin.aiGenerated && !isEditing && (
                      <button
                        type="button"
                        className="pin-accept-ai-btn"
                        title="采纳此 AI 预审建议为正式审核意见"
                        onClick={() =>
                          onUpdatePin(pin.id, { aiGenerated: false })
                        }
                      >
                        采纳
                      </button>
                    )}
                    <button
                      type="button"
                      className={`review-card-icon-btn ${pin.resolved ? 'done' : ''}`}
                      title={pin.resolved ? '标记为待修改' : '勾选标记为已解决'}
                      onClick={() => onToggleResolvePin(pin.id)}
                    >
                      <CheckCircle2 size={14} />
                    </button>
                    {!isEditing && (
                      <button
                        type="button"
                        className="review-card-icon-btn"
                        title="编辑此条意见"
                        onClick={() => beginEdit(pin)}
                      >
                        <Pencil size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="review-card-icon-btn danger"
                      title="删除此图钉"
                      onClick={() => onDeletePin(pin.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div
                    className="review-pin-editor"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {hasBothImages && (
                      <div className="review-target-inline">
                        <span>归属：</span>
                        <button
                          type="button"
                          className={`target-filter-pill left ${
                            draftTarget === 'left' ? 'active' : ''
                          }`}
                          onClick={() => setDraftTarget('left')}
                        >
                          图 1 (左)
                        </button>
                        <button
                          type="button"
                          className={`target-filter-pill right ${
                            draftTarget === 'right' ? 'active' : ''
                          }`}
                          onClick={() => setDraftTarget('right')}
                        >
                          图 2 (右)
                        </button>
                      </div>
                    )}
                    <textarea
                      className="review-textarea"
                      rows={3}
                      value={draftText}
                      autoFocus
                      placeholder="输入具体的美术修改建议..."
                      onChange={(e) => setDraftText(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                          e.preventDefault();
                          commitEdit(pin.id);
                        } else if (e.key === 'Escape') {
                          setEditingPinId(null);
                        }
                      }}
                    />
                    <div className="review-sev-row">
                      {(['critical', 'major', 'minor'] as ReviewSeverity[]).map(
                        (sv) => {
                          const m = SEVERITY_META[sv];
                          return (
                            <button
                              key={sv}
                              type="button"
                              className={`sev-choice-btn ${
                                draftSeverity === sv ? 'active' : ''
                              }`}
                              style={
                                draftSeverity === sv
                                  ? {
                                      borderColor: m.color,
                                      color: m.color,
                                      background: m.bg,
                                    }
                                  : undefined
                              }
                              onClick={() => setDraftSeverity(sv)}
                            >
                              {m.label}
                            </button>
                          );
                        }
                      )}
                    </div>
                    <div className="review-tags-picker">
                      {customTags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`review-tag-chip ${
                            draftTags.includes(tag) ? 'active' : ''
                          }`}
                          onClick={() => toggleDraftTag(tag)}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                    <div className="review-editor-btns">
                      <button
                        type="button"
                        className="mini-action-btn"
                        onClick={() => setEditingPinId(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="review-save-mini-btn"
                        onClick={() => commitEdit(pin.id)}
                      >
                        保存修改
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="review-pin-text">
                      {pin.text || '（点击编辑补充修改意见）'}
                    </div>
                    {pin.tags.length > 0 && (
                      <div className="review-pin-tags">
                        {pin.tags.map((tag) => (
                          <span key={tag} className="review-tag-readonly">
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 底部一键多形态交付栏 */}
      <div className="review-drawer-footer">
        <div className="review-export-label">
          交付给画师 / 外包（本组涂鸦 {review.strokes.length} 笔）
        </div>
        <div className="review-export-grid">
          <button
            type="button"
            className="review-export-btn primary"
            onClick={() => onExportFeedbackPng('current')}
            title="将当前组的红笔涂鸦、编号图钉与右侧文字意见合成为一张高清 PNG 反馈图"
          >
            <ImageIcon size={13} />
            反馈图 PNG
          </button>
          <button
            type="button"
            className="review-export-btn"
            onClick={() => onCopyChecklist(totalGroups > 1 ? 'all' : 'current')}
            title="一键复制结构化纯文本/Markdown 修改清单，可直接发飞书/微信/Jira"
          >
            <ClipboardCopy size={13} />
            复制清单
          </button>
          <button
            type="button"
            className="review-export-btn"
            onClick={onExportHtmlReport}
            title="导出与当前界面完全一致的只读单文件交互式 HTML（无顶部菜单栏）"
          >
            <FileCode2 size={13} />
            HTML 报告
          </button>
          {totalGroups > 1 && (
            <button
              type="button"
              className="review-export-btn"
              onClick={() => onExportFeedbackPng('all')}
              title="将所有有效对比组一键批量导出为带批注反馈图 PNG"
            >
              <ImageIcon size={13} />
              全部反馈图
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
