import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import { CompareGroup } from '../types';
import { buildImageUrl, normalizeKey } from '../utils';

interface ExportModalProps {
  open: boolean;
  initialTab?: 'images' | 'video';
  projectName: string;
  compareGroups: CompareGroup[];
  activeGroupIndex: number;
  fileVersions: Record<string, number>;
  onClose: () => void;
  onNotify: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

function easeInOutSine(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return -(Math.cos(Math.PI * x) - 1) / 2;
}

// 电影级扫过滑块轨迹：50% 定格 -> 右扫 88% -> 左扫 12% -> 回归 50%
function computeSliderPosition(progress: number): number {
  if (progress < 0.1) return 50;
  if (progress < 0.36) {
    const t = (progress - 0.1) / 0.26;
    return 50 + (88 - 50) * easeInOutSine(t);
  }
  if (progress < 0.72) {
    const t = (progress - 0.36) / 0.36;
    return 88 + (12 - 88) * easeInOutSine(t);
  }
  if (progress < 0.92) {
    const t = (progress - 0.72) / 0.2;
    return 12 + (50 - 12) * easeInOutSine(t);
  }
  return 50;
}

function pickBestVideoMime(): { mimeType: string; ext: 'mp4' | 'webm' } {
  const candidates: { mimeType: string; ext: 'mp4' | 'webm' }[] = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
    { mimeType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ];
  for (const c of candidates) {
    if (
      typeof MediaRecorder !== 'undefined' &&
      MediaRecorder.isTypeSupported(c.mimeType)
    ) {
      return c;
    }
  }
  return { mimeType: 'video/webm', ext: 'webm' };
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  initialTab = 'images',
  projectName,
  compareGroups,
  activeGroupIndex,
  fileVersions,
  onClose,
  onNotify,
}) => {
  const [tab, setTab] = useState<'images' | 'video'>(initialTab);
  const [splitMode, setSplitMode] = useState<'current' | 'half'>('half');
  const [drawDividerLine, setDrawDividerLine] = useState(true);

  const [videoScope, setVideoScope] = useState<'current' | 'all'>('all');
  const [videoResolution, setVideoResolution] = useState<'1080p' | '2k'>('1080p');
  const [secondsPerGroup, setSecondsPerGroup] = useState<3 | 4 | 6>(4);
  const [showGroupLabel, setShowGroupLabel] = useState(true);

  const [isExporting, setIsExporting] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [lastResult, setLastResult] = useState<{
    message: string;
    targetPath: string;
    isFolder: boolean;
  } | null>(null);

  const cancelRef = useRef(false);

  React.useEffect(() => {
    if (open) {
      setTab(initialTab);
      setLastResult(null);
      setProgressText('');
      setProgressPct(0);
      cancelRef.current = false;
    }
  }, [open, initialTab]);

  const validGroups = useMemo(() => {
    return compareGroups
      .map((g, idx) => ({
        index: idx,
        id: g.id,
        name: g.name?.trim() || `第${idx + 1}组`,
        leftImage: g.leftImage,
        rightImage: g.rightImage,
        splitPosition: g.splitPosition,
      }))
      .filter((g) => Boolean(g.leftImage || g.rightImage));
  }, [compareGroups]);

  const currentValidGroup = useMemo(() => {
    return validGroups.find((g) => g.index === activeGroupIndex) || validGroups[0] || null;
  }, [activeGroupIndex, validGroups]);

  if (!open) return null;

  const handleExportSplitImages = async () => {
    if (validGroups.length === 0) {
      onNotify('当前工程暂无可导出的对比组图片', 'warning');
      return;
    }
    setIsExporting(true);
    setLastResult(null);
    setProgressPct(35);
    setProgressText(`正在合成 ${validGroups.length} 组高清对比拼接图...`);

    try {
      const res = await window.api.exportBatchSplitImages({
        projectName,
        groups: validGroups,
        splitMode,
        drawDividerLine,
      });
      if (res.canceled) {
        setIsExporting(false);
        setProgressText('');
        return;
      }
      if (res.ok && res.outputDir) {
        setProgressPct(100);
        setLastResult({
          message: `已成功批量导出 ${res.exportedCount || 0} 张高清对比拼接图`,
          targetPath: res.outputDir,
          isFolder: true,
        });
      } else {
        onNotify(res.error || '批量导出拼接图失败', 'error');
      }
    } catch (err: any) {
      onNotify(`批量导出失败：${err?.message || String(err)}`, 'error');
    } finally {
      setIsExporting(false);
      setProgressText('');
    }
  };

  const loadBitmapForVideo = async (
    filePath: string | null
  ): Promise<ImageBitmap | null> => {
    if (!filePath) return null;
    const ver = fileVersions[normalizeKey(filePath)] || 0;
    const url = buildImageUrl(filePath, ver, 'proxy', 2560);
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return createImageBitmap(blob);
  };

  const handleExportVideo = async () => {
    const targetGroups =
      videoScope === 'current'
        ? currentValidGroup
          ? [currentValidGroup]
          : []
        : validGroups;

    if (targetGroups.length === 0) {
      onNotify('没有可供录制的有效对比组', 'warning');
      return;
    }

    cancelRef.current = false;
    setIsExporting(true);
    setLastResult(null);
    setProgressPct(5);
    setProgressText('正在准备 GPU 离屏图像纹理...');

    const loadedPairs: {
      label: string;
      left: ImageBitmap | null;
      right: ImageBitmap | null;
    }[] = [];

    try {
      for (let i = 0; i < targetGroups.length; i++) {
        if (cancelRef.current) throw new Error('USER_CANCELED');
        const g = targetGroups[i];
        setProgressText(
          `正在加载第 ${i + 1} / ${targetGroups.length} 组纹理（${g.name}）...`
        );
        const [leftBmp, rightBmp] = await Promise.all([
          loadBitmapForVideo(g.leftImage),
          loadBitmapForVideo(g.rightImage),
        ]);
        loadedPairs.push({
          label: `${String(g.index + 1).padStart(2, '0')} · ${g.name}`,
          left: leftBmp,
          right: rightBmp,
        });
      }

      const width = videoResolution === '2k' ? 2560 : 1920;
      const height = videoResolution === '2k' ? 1440 : 1080;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('无法创建 GPU 离屏录制画布');

      const { mimeType, ext } = pickBestVideoMime();
      const stream = canvas.captureStream(60);
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: videoResolution === '2k' ? 18_000_000 : 12_000_000,
      });

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const stoppedPromise = new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
        recorder.onerror = (ev: any) =>
          reject(new Error(ev?.error?.message || '录制编码异常'));
      });

      const drawContained = (bmp: ImageBitmap) => {
        const padW = width * 0.96;
        const padH = height * 0.94;
        const scale = Math.min(padW / bmp.width, padH / bmp.height);
        const dw = bmp.width * scale;
        const dh = bmp.height * scale;
        const dx = (width - dw) * 0.5;
        const dy = (height - dh) * 0.5;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, dx, dy, dw, dh);
      };

      const durationPerGroupMs = secondsPerGroup * 1000;
      const totalDurationMs = durationPerGroupMs * loadedPairs.length;

      recorder.start(250);
      const startTime = performance.now();

      await new Promise<void>((resolve, reject) => {
        const renderStep = (now: number) => {
          if (cancelRef.current) {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
            reject(new Error('USER_CANCELED'));
            return;
          }

          const elapsed = now - startTime;
          const totalRatio = Math.min(1, elapsed / totalDurationMs);
          const groupIdx = Math.min(
            loadedPairs.length - 1,
            Math.floor(elapsed / durationPerGroupMs)
          );
          const groupElapsed = elapsed - groupIdx * durationPerGroupMs;
          const groupProgress = Math.min(1, groupElapsed / durationPerGroupMs);
          const pair = loadedPairs[groupIdx];

          // 背景填充
          ctx.fillStyle = '#0d1016';
          ctx.fillRect(0, 0, width, height);

          const splitPct = computeSliderPosition(groupProgress);
          const splitX = Math.round((splitPct / 100) * width);

          if (pair.right) {
            ctx.save();
            if (pair.left) {
              ctx.beginPath();
              ctx.rect(splitX, 0, width - splitX, height);
              ctx.clip();
            }
            drawContained(pair.right);
            ctx.restore();
          }

          if (pair.left) {
            ctx.save();
            if (pair.right) {
              ctx.beginPath();
              ctx.rect(0, 0, splitX, height);
              ctx.clip();
            }
            drawContained(pair.left);
            ctx.restore();
          }

          // 精细光学滑块线
          if (pair.left && pair.right) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
            ctx.fillRect(splitX, 0, Math.max(2, Math.round(width / 960)), height);
          }

          // 淡雅左上角组标题标签
          if (showGroupLabel) {
            ctx.save();
            const fontSize = Math.round(height * 0.022);
            ctx.font = `600 ${fontSize}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
            const textMetrics = ctx.measureText(pair.label);
            const padX = Math.round(fontSize * 0.85);
            const boxW = textMetrics.width + padX * 2;
            const boxH = Math.round(fontSize * 1.9);
            const bx = Math.round(width * 0.024);
            const by = Math.round(height * 0.028);

            ctx.fillStyle = 'rgba(15, 18, 26, 0.68)';
            ctx.beginPath();
            ctx.roundRect(bx, by, boxW, boxH, 10);
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.fillStyle = 'rgba(241, 245, 249, 0.94)';
            ctx.textBaseline = 'middle';
            ctx.fillText(pair.label, bx + padX, by + boxH * 0.52);
            ctx.restore();
          }

          // 多组串烧时柔和暗场转场（每组首尾 120ms）
          if (loadedPairs.length > 1) {
            const fadeMs = 120;
            let fadeAlpha = 0;
            if (groupElapsed < fadeMs) {
              fadeAlpha = 1 - groupElapsed / fadeMs;
            } else if (durationPerGroupMs - groupElapsed < fadeMs) {
              fadeAlpha = 1 - (durationPerGroupMs - groupElapsed) / fadeMs;
            }
            if (fadeAlpha > 0.01) {
              ctx.fillStyle = `rgba(13, 16, 22, ${fadeAlpha.toFixed(3)})`;
              ctx.fillRect(0, 0, width, height);
            }
          }

          const pct = Math.min(96, Math.round(10 + totalRatio * 86));
          setProgressPct(pct);
          setProgressText(
            `正在录制 60fps 滑块演示（${groupIdx + 1} / ${loadedPairs.length} 组 · ${pct}%）...`
          );

          if (elapsed < totalDurationMs) {
            requestAnimationFrame(renderStep);
          } else {
            recorder.stop();
            resolve();
          }
        };

        requestAnimationFrame(renderStep);
      });

      const videoBlob = await stoppedPromise;
      setProgressText('正在保存演示视频文件...');
      setProgressPct(98);

      const arrayBuf = await videoBlob.arrayBuffer();
      const saveRes = await window.api.saveExportedVideo({
        defaultFileName: `${projectName || 'LumenDiff'}_滑块对比演示`,
        ext,
        bytes: new Uint8Array(arrayBuf),
      });

      if (saveRes.canceled) {
        setProgressText('');
        setIsExporting(false);
        return;
      }

      if (saveRes.ok && saveRes.filePath) {
        setProgressPct(100);
        setLastResult({
          message: `滑块对比演示视频已保存（.${ext.toUpperCase()} · ${loadedPairs.length} 组）`,
          targetPath: saveRes.filePath,
          isFolder: false,
        });
      } else {
        onNotify(saveRes.error || '保存演示视频失败', 'error');
      }
    } catch (err: any) {
      if (err?.message !== 'USER_CANCELED') {
        onNotify(`录制演示视频失败：${err?.message || String(err)}`, 'error');
      }
    } finally {
      for (const p of loadedPairs) {
        try {
          p.left?.close();
          p.right?.close();
        } catch {
          // ignore
        }
      }
      setIsExporting(false);
      setProgressText('');
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!isExporting) onClose();
      }}
    >
      <div
        className="modal-card export-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-row">
            <Film size={17} color="var(--accent-primary)" />
            <span>导出审片对比报告与演示视频</span>
          </div>
          <button
            className="icon-btn"
            disabled={isExporting}
            onClick={onClose}
            title="关闭"
          >
            <X size={15} />
          </button>
        </div>

        <div className="export-tab-switch">
          <button
            type="button"
            className={`export-tab-btn ${tab === 'images' ? 'active' : ''}`}
            disabled={isExporting}
            onClick={() => {
              setTab('images');
              setLastResult(null);
            }}
          >
            <ImageIcon size={14} />
            批量导出对比拼接图 (PNG)
          </button>
          <button
            type="button"
            className={`export-tab-btn ${tab === 'video' ? 'active' : ''}`}
            disabled={isExporting}
            onClick={() => {
              setTab('video');
              setLastResult(null);
            }}
          >
            <Film size={14} />
            生成自动滑块演示视频
          </button>
        </div>

        <div className="modal-body export-modal-body">
          {tab === 'images' ? (
            <>
              <div className="export-summary-banner">
                当前工程共有 <strong>{validGroups.length}</strong> 组有效对比（最多支持 12 组），将批量合成为无损 PNG 审片拼接图。
              </div>

              <div className="export-option-group">
                <div className="export-option-label">拼接分界位置</div>
                <div className="export-segmented">
                  <button
                    type="button"
                    className={`export-seg-btn ${splitMode === 'half' ? 'active' : ''}`}
                    onClick={() => setSplitMode('half')}
                  >
                    统一 50 / 50 对半拼接
                  </button>
                  <button
                    type="button"
                    className={`export-seg-btn ${splitMode === 'current' ? 'active' : ''}`}
                    onClick={() => setSplitMode('current')}
                  >
                    保留每组当前中线位置
                  </button>
                </div>
              </div>

              <label className="export-checkbox-row">
                <input
                  type="checkbox"
                  checked={drawDividerLine}
                  onChange={(e) => setDrawDividerLine(e.target.checked)}
                />
                <span>在拼接处绘制极细半透明分界参考线</span>
              </label>
            </>
          ) : (
            <>
              <div className="export-summary-banner">
                通过 GPU 离屏 60fps 渲染引擎自动生成平滑往返扫过的滑块对比演示视频（优先直出 MP4，或高清 WebM）。
              </div>

              <div className="export-option-group">
                <div className="export-option-label">演示范围</div>
                <div className="export-segmented">
                  <button
                    type="button"
                    className={`export-seg-btn ${videoScope === 'all' ? 'active' : ''}`}
                    onClick={() => setVideoScope('all')}
                  >
                    全部有效对比组串烧（{validGroups.length} 组）
                  </button>
                  <button
                    type="button"
                    className={`export-seg-btn ${videoScope === 'current' ? 'active' : ''}`}
                    onClick={() => setVideoScope('current')}
                  >
                    仅当前第 {activeGroupIndex + 1} 组
                  </button>
                </div>
              </div>

              <div className="export-option-row-2col">
                <div className="export-option-group">
                  <div className="export-option-label">输出清晰度</div>
                  <div className="export-segmented">
                    <button
                      type="button"
                      className={`export-seg-btn ${videoResolution === '1080p' ? 'active' : ''}`}
                      onClick={() => setVideoResolution('1080p')}
                    >
                      1080p
                    </button>
                    <button
                      type="button"
                      className={`export-seg-btn ${videoResolution === '2k' ? 'active' : ''}`}
                      onClick={() => setVideoResolution('2k')}
                    >
                      2K 超清
                    </button>
                  </div>
                </div>

                <div className="export-option-group">
                  <div className="export-option-label">每组扫过时长</div>
                  <div className="export-segmented">
                    {([3, 4, 6] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className={`export-seg-btn ${secondsPerGroup === sec ? 'active' : ''}`}
                        onClick={() => setSecondsPerGroup(sec)}
                      >
                        {sec}秒
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <label className="export-checkbox-row">
                <input
                  type="checkbox"
                  checked={showGroupLabel}
                  onChange={(e) => setShowGroupLabel(e.target.checked)}
                />
                <span>画面左上角显示极简淡雅组名称角标</span>
              </label>
            </>
          )}

          {isExporting && (
            <div className="export-progress-box">
              <div className="export-progress-head">
                <Loader2 size={14} className="spin-icon" />
                <span>{progressText || '处理中...'}</span>
              </div>
              <div className="export-progress-track">
                <div
                  className="export-progress-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {lastResult && (
            <div className="export-success-box">
              <div className="export-success-text">
                <CheckCircle2 size={15} />
                <span>{lastResult.message}</span>
              </div>
              <button
                type="button"
                className="secondary-btn"
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  if (lastResult.isFolder) {
                    window.api.openFolderPath(lastResult.targetPath);
                  } else {
                    window.api.revealInExplorer(lastResult.targetPath);
                  }
                }}
              >
                <FolderOpen size={13} />
                打开位置
              </button>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {isExporting ? (
            <button
              className="secondary-btn"
              onClick={() => {
                cancelRef.current = true;
              }}
            >
              取消导出
            </button>
          ) : (
            <>
              <button className="secondary-btn" onClick={onClose}>
                关闭
              </button>
              <button
                className="primary-btn"
                disabled={validGroups.length === 0}
                onClick={
                  tab === 'images' ? handleExportSplitImages : handleExportVideo
                }
              >
                {tab === 'images' ? (
                  <>
                    <ImageIcon size={14} />
                    选择目录并批量导出 ({validGroups.length} 组)
                  </>
                ) : (
                  <>
                    <Film size={14} />
                    开始生成滑块演示视频
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
