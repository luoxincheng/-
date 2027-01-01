import { CompareGroup, GroupReviewData, ReviewSeverity, ReviewStatus } from './types';
import { getBaseName } from './utils';

export const PRESET_ART_TAGS = [
  '结构/透视',
  '光影/素描',
  '材质/质感',
  '配色',
  '抠图边缘',
  '穿模/AI瑕疵',
  '构图',
  '规范',
] as const;

export const TEAM_TAG_TEMPLATES: { id: string; name: string; tags: string[] }[] = [
  {
    id: 'general',
    name: '通用美术',
    tags: [...PRESET_ART_TAGS],
  },
  {
    id: 'character',
    name: '角色原画',
    tags: ['头身比例', '五官神态', '手部结构', '服饰褶皱', '剪影轮廓', '光影层次', '质感细节', '穿模/AI瑕疵'],
  },
  {
    id: '3d-pbr',
    name: '3D / 材质贴图',
    tags: ['法线接缝', '金属度/粗糙度', '穿模/破面', 'UV拉伸', 'AO脏黑', '贴图精度', '剪影剪裁', '命名规范'],
  },
  {
    id: 'ui-design',
    name: 'UI 界面',
    tags: ['像素对齐', '留白间距', '字号层级', '对比度可读', '图标统一', '切图白边', '暗色适配', '多语言溢出'],
  },
];

const CUSTOM_TAGS_STORAGE_KEY = 'lumendiff.customReviewTags.v1';

export function loadSavedReviewTags(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_TAGS_STORAGE_KEY);
    if (!raw) return [...PRESET_ART_TAGS];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    }
  } catch {
    // fallback
  }
  return [...PRESET_ART_TAGS];
}

export function saveReviewTags(tags: string[]) {
  try {
    localStorage.setItem(CUSTOM_TAGS_STORAGE_KEY, JSON.stringify(tags));
  } catch {
    // ignore
  }
}

export const REDLINE_COLORS = [
  { label: '审核红', value: '#ef4444' },
  { label: '琥珀黄', value: '#f59e0b' },
  { label: '青蓝', value: '#38bdf8' },
  { label: '纯白', value: '#ffffff' },
] as const;

export const SEVERITY_META: Record<
  ReviewSeverity,
  { label: string; short: string; color: string; bg: string }
> = {
  critical: {
    label: '必改',
    short: '必改',
    color: '#ef4444',
    bg: 'rgba(239, 68, 68, 0.16)',
  },
  major: {
    label: '建议优化',
    short: '优化',
    color: '#f59e0b',
    bg: 'rgba(245, 158, 11, 0.16)',
  },
  minor: {
    label: '细节微调',
    short: '微调',
    color: '#38bdf8',
    bg: 'rgba(56, 189, 248, 0.16)',
  },
};

export const STATUS_META: Record<
  ReviewStatus,
  { label: string; emoji: string; color: string; bg: string }
> = {
  pending: {
    label: '待定',
    emoji: '⏳',
    color: '#94a3b8',
    bg: 'rgba(148, 163, 184, 0.16)',
  },
  approved: {
    label: '通过',
    emoji: '✅',
    color: '#22c55e',
    bg: 'rgba(34, 197, 94, 0.16)',
  },
  changes_requested: {
    label: '需修改',
    emoji: '🔁',
    color: '#ef4444',
    bg: 'rgba(239, 68, 68, 0.16)',
  },
};

export function createEmptyReviewData(): GroupReviewData {
  return {
    status: 'pending',
    pins: [],
    strokes: [],
    updatedAt: Date.now(),
  };
}

export function getGroupReview(group: CompareGroup | undefined): GroupReviewData {
  if (!group?.review) {
    return { status: 'pending', pins: [], strokes: [] };
  }
  return {
    status: group.review.status || 'pending',
    pins: Array.isArray(group.review.pins) ? group.review.pins : [],
    strokes: Array.isArray(group.review.strokes) ? group.review.strokes : [],
    updatedAt: group.review.updatedAt,
  };
}

/**
 * 一键生成结构化文字反馈清单（含图1/图2归属与 AI 预审标识）
 */
export function buildReviewChecklistText(
  projectName: string,
  groups: CompareGroup[],
  onlyGroupIndex?: number
): string {
  const targetGroups =
    typeof onlyGroupIndex === 'number'
      ? [{ group: groups[onlyGroupIndex], idx: onlyGroupIndex }].filter((x) => Boolean(x.group))
      : groups.map((group, idx) => ({ group, idx }));

  const lines: string[] = [];
  lines.push(`【美术审核反馈】${projectName || '未命名比对工程'}`);
  lines.push('');

  for (const { group, idx } of targetGroups) {
    if (!group.leftImage && !group.rightImage) continue;
    const rev = getGroupReview(group);
    const statusInfo = STATUS_META[rev.status];
    const gName = group.name?.trim() || `第 ${idx + 1} 组`;
    const leftName = group.leftImage ? getBaseName(group.leftImage) : '未指定';
    const rightName = group.rightImage ? getBaseName(group.rightImage) : '未指定';

    lines.push(`■ ${gName}  [${statusInfo.emoji} ${statusInfo.label}]`);
    lines.push(`  图1(左): ${leftName}  |  图2(右): ${rightName}`);

    if (rev.pins.length === 0) {
      if (rev.strokes.length > 0) {
        lines.push(`  - 包含 ${rev.strokes.length} 处红笔涂鸦批注（详见反馈图）`);
      } else {
        lines.push('  - 暂无具体修改意见');
      }
    } else {
      for (const pin of rev.pins) {
        const sev = SEVERITY_META[pin.severity] || SEVERITY_META.major;
        const doneMark = pin.resolved ? '[已解决] ' : '';
        const aiMark = pin.aiGenerated ? '[AI预审] ' : '';
        const targetMark = pin.target === 'right' ? '[图2] ' : '[图1] ';
        const tagText = pin.tags.length > 0 ? ` (${pin.tags.join('、')})` : '';
        lines.push(
          `  #${pin.number} ${targetMark}${doneMark}${aiMark}[${sev.label}]${tagText}：${pin.text || '（无文字描述）'}`
        );
      }
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}
