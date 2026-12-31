import React from 'react';
import { AlertTriangle, FolderSearch, X } from 'lucide-react';
import { getBaseName } from '../utils';

interface MissingResourcesModalProps {
  missingFiles: string[];
  missingDirs: string[];
  onRelinkByFolder: () => void;
  onClose: () => void;
}

export const MissingResourcesModal: React.FC<MissingResourcesModalProps> = ({
  missingFiles,
  missingDirs,
  onRelinkByFolder,
  onClose,
}) => {
  const totalCount = missingFiles.length + missingDirs.length;
  if (totalCount === 0) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-wrap">
            <AlertTriangle size={16} color="var(--accent-right)" />
            <span>发现 {totalCount} 项缺失资源</span>
          </div>
          <button className="icon-btn" onClick={onClose} title="忽略并关闭">
            <X size={15} />
          </button>
        </div>

        <div className="modal-desc">
          以下文件或目录在当前电脑中未找到。只需选择一次新的父文件夹，应用将按文件名自动批量找回并修复所有断链与历史记录。
        </div>

        <div className="modal-list">
          {missingDirs.map((d) => (
            <div key={`dir-${d}`} className="modal-list-item">
              <span className="modal-tag dir">目录</span>
              <span className="modal-item-name" title={d}>
                {getBaseName(d)}
              </span>
              <span className="modal-item-path" title={d}>
                {d}
              </span>
            </div>
          ))}
          {missingFiles.map((f) => (
            <div key={`file-${f}`} className="modal-list-item">
              <span className="modal-tag file">图片</span>
              <span className="modal-item-name" title={f}>
                {getBaseName(f)}
              </span>
              <span className="modal-item-path" title={f}>
                {f}
              </span>
            </div>
          ))}
        </div>

        <div className="modal-footer">
          <button className="secondary-btn" onClick={onClose}>
            稍后处理
          </button>
          <button className="primary-btn" onClick={onRelinkByFolder}>
            <FolderSearch size={15} />
            选择新文件夹批量找回
          </button>
        </div>
      </div>
    </div>
  );
};
