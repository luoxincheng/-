import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Crosshair,
  FileCode2,
  Image as ImageIcon,
  MessageSquarePlus,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import {
  CompareGroup,
  DockPosition,
  ReviewPin,
  ReviewSeverity,
  ReviewStatus,
} from '../types';
import {
  getGroupReview,
  PRESET_ART_TAGS,
  SEVERITY_META,
  STATUS_META,
} from '../reviewConstants';

interface ReviewDrawerProps {
  open: boolean;
  dockPosition: DockPosition;
  group: CompareGroup | undefined;
  groupIndex: number;
  totalGroups: number;
  selectedPinId: string | null;
  onClose: () => void;
  onStartAddPin: () => void;
  onChangeStatus: (status: ReviewStatus) => void;
  onFocusPin: (pin: ReviewPin) => void;
  onToggleResolvePin: (pinId: string) => void;
  onUpdatePin: (
    pinId: string,
    patch: Partial<Pick<ReviewPin, 'text' | 'severity' | 'tags' | 'resolved'>>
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
  selectedPinId,
  onClose,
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
  const [editingPinId, setEditingPinId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftSeverity, setDraftSeverity] = useState<ReviewSeverity>('major');
  const [draftTags, setDraftTags] = useState<string[]>([]);

  const review = getGroupReview(group);
  const pins = review.pins;

  const openCount = useMemo(() => pins.filter((p) => !p.resolved).length, [pins]);
  const resolvedCount = pins.length - openCount;

  const filteredPins = useMemo(() => {
    if (filterMode === 'open') return pins.filter((p) => !p.resolved);
    if (filterMode === 'resolved') return pins.filter((p) => p.resolved);
    return pins;
  }, [filterMode, pins]);

  if (!open) return null;

  // 智能避让资产栏位置：资产栏在右侧时，反馈抽屉贴画布左侧；其余情况贴画布右侧
  const drawerSide: 'left' | 'right' = dockPosition === 'right' ? 'left' : 'right';
  const groupTitle = group?.name?.trim() || `第 ${groupIndex + 1} 组`;

  const beginEdit = (pin: ReviewPin) => {
    setEditingPinId(pin.id);
    setDraftText(pin.text);
    setDraftSeverity(pin.severity);
    setDraftTags([...pin.tags]);
  };

  const commitEdit = (pinId: string) => {
    onUpdatePin(pinId, {
      text: draftText.trim(),
      severity: draftSeverity,
      tags: draftTags,
    });
    setEditingPinId(null);
  };

  const toggleDraftTag = (tag: string) => {
    setDraftTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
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
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          title="收起反馈面板"
        >
          <X size={14} />
        </button>
      </div>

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
          onClick={onStartAddPin}
          title="切换至图钉工具并在画布任意位置点击添加反馈"
        >
          <MessageSquarePlus size={12} />
          落图钉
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

            return (
              <div
                key={pin.id}
                className={`review-pin-card ${isSelected ? 'selected' : ''} ${
                  pin.resolved ? 'resolved' : ''
                }`}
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
                    <span
                      className="review-sev-badge"
                      style={{
                        color: pin.resolved ? 'var(--accent-green)' : sev.color,
                        background: pin.resolved
                          ? 'rgba(34, 197, 94, 0.14)'
                          : sev.bg,
                      }}
                    >
                      {pin.resolved ? '已解决' : sev.label}
                    </span>
                  </div>

                  <div
                    className="review-pin-card-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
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
                      {PRESET_ART_TAGS.map((tag) => (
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
            title="导出零依赖单文件交互式 HTML 审片报告，画师浏览器双击直接拖中线看批注"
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
