import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  FileArchive,
  FilePlus2,
  Film,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  ImagePlus,
  Link2,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Save,
  SaveAll,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { DockPosition, RecentProject } from '../types';

interface TitleBarProps {
  projectName: string;
  projectPath: string | null;
  isDirty: boolean;
  recentProjects: RecentProject[];
  theme: 'dark' | 'light';
  dockPosition: DockPosition;
  dockCollapsed: boolean;
  onNewProject: () => void;
  onOpenProject: () => void;
  onOpenRecentProject: (path: string) => void;
  onClearRecentProjects: () => void;
  onSaveProject: () => void;
  onSaveProjectAs: () => void;
  onExportPortableZip: () => void;
  onOpenExportModal: (tab: 'images' | 'video') => void;
  onOpenApiModal: () => void;
  onClearThumbCache: () => void;
  onAddDirectory: () => void;
  onAddImages: () => void;
  onRegisterFileAssoc: () => void;
  onToggleTheme: () => void;
  onChangeDockPosition: (pos: DockPosition) => void;
  onToggleDockCollapsed: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  projectName,
  projectPath,
  isDirty,
  recentProjects,
  theme,
  dockPosition,
  dockCollapsed,
  onNewProject,
  onOpenProject,
  onOpenRecentProject,
  onClearRecentProjects,
  onSaveProject,
  onSaveProjectAs,
  onExportPortableZip,
  onOpenExportModal,
  onOpenApiModal,
  onClearThumbCache,
  onAddDirectory,
  onAddImages,
  onRegisterFileAssoc,
  onToggleTheme,
  onChangeDockPosition,
  onToggleDockCollapsed,
}) => {
  const [openMenu, setOpenMenu] = useState<'file' | 'view' | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    window.api.isWindowMaximized().then(setIsMaximized).catch(() => {});
    const unsub = window.api.onMaximizedChanged(setIsMaximized);
    return unsub;
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openMenu]);

  const runAndClose = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  return (
    <header className="titlebar">
      <div className="titlebar-left" ref={menuContainerRef}>
        <div className="app-brand" title="LumenDiff">
          <img
            src="./icon.png"
            alt="LumenDiff"
            className="brand-icon-img"
            draggable={false}
          />
        </div>

        <nav className="menu-bar">
          <div className="menu-trigger-wrap">
            <button
              className={`menu-trigger ${openMenu === 'file' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu('file');
              }}
            >
              文件
            </button>

            {openMenu === 'file' && (
              <div className="menu-dropdown" style={{ minWidth: 305 }}>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onNewProject)}
                >
                  <span className="menu-item-left">
                    <FilePlus2 size={14} />
                    新建比对工程
                  </span>
                  <span className="menu-shortcut">Ctrl+N</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onOpenProject)}
                >
                  <span className="menu-item-left">
                    <FolderOpen size={14} />
                    打开工程 (.imgcmp)...
                  </span>
                  <span className="menu-shortcut">Ctrl+O</span>
                </button>

                <div className="menu-divider" />

                <button
                  className="menu-item"
                  onClick={() => runAndClose(onSaveProject)}
                >
                  <span className="menu-item-left">
                    <Save size={14} />
                    保存工程
                  </span>
                  <span className="menu-shortcut">Ctrl+S</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onSaveProjectAs)}
                >
                  <span className="menu-item-left">
                    <SaveAll size={14} />
                    另存为工程...
                  </span>
                  <span className="menu-shortcut">Ctrl+Alt+S</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onExportPortableZip)}
                >
                  <span className="menu-item-left">
                    <FileArchive size={14} />
                    导出便携工程包 (.zip 含图)...
                  </span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(() => onOpenExportModal('images'))}
                >
                  <span className="menu-item-left">
                    <ImageIcon size={14} />
                    批量导出对比拼接图 (PNG)...
                  </span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(() => onOpenExportModal('video'))}
                >
                  <span className="menu-item-left">
                    <Film size={14} />
                    生成自动滑块演示视频...
                  </span>
                </button>

                <div className="menu-divider" />

                <button
                  className="menu-item"
                  onClick={() => runAndClose(onAddDirectory)}
                >
                  <span className="menu-item-left">
                    <FolderPlus size={14} />
                    导入图片目录...
                  </span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onAddImages)}
                >
                  <span className="menu-item-left">
                    <ImagePlus size={14} />
                    导入图片文件（含 PSD/HDR/TIFF）...
                  </span>
                </button>

                <div className="menu-divider" />

                <div className="menu-section-title">
                  <span>最近工程（最多 5 次）</span>
                  {recentProjects.length > 0 && (
                    <button
                      className="dir-chip-remove"
                      title="清空最近工程记录"
                      onClick={(e) => {
                        e.stopPropagation();
                        onClearRecentProjects();
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>

                {recentProjects.length === 0 ? (
                  <div className="menu-empty-hint">暂无最近打开的工程</div>
                ) : (
                  recentProjects.slice(0, 5).map((item, idx) => (
                    <button
                      key={item.path}
                      className="menu-item menu-recent-item"
                      onClick={() =>
                        runAndClose(() => onOpenRecentProject(item.path))
                      }
                      title={item.path}
                    >
                      <span className="menu-recent-name">
                        {idx + 1}. {item.name}.imgcmp
                      </span>
                      <span className="menu-recent-path">{item.path}</span>
                    </button>
                  ))
                )}

                <div className="menu-divider" />

                <button
                  className="menu-item"
                  onClick={() => runAndClose(onOpenApiModal)}
                >
                  <span className="menu-item-left">
                    <Bot size={14} />
                    AI 接口与专属 Skill (API)...
                  </span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onRegisterFileAssoc)}
                >
                  <span className="menu-item-left">
                    <Link2 size={14} />
                    关联 .imgcmp 文件（双击直接打开）
                  </span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onClearThumbCache)}
                >
                  <span className="menu-item-left">
                    <Trash2 size={14} />
                    清理缩略图磁盘缓存
                  </span>
                </button>
              </div>
            )}
          </div>

          <div className="menu-trigger-wrap">
            <button
              className={`menu-trigger ${openMenu === 'view' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu('view');
              }}
            >
              布局与视图
            </button>

            {openMenu === 'view' && (
              <div className="menu-dropdown">
                <div className="menu-section-title">资产栏停靠位置</div>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(() => onChangeDockPosition('right'))}
                >
                  <span className="menu-item-left">
                    <PanelRight size={14} />
                    停靠在右侧边框
                  </span>
                  {dockPosition === 'right' && (
                    <span className="menu-shortcut">当前</span>
                  )}
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(() => onChangeDockPosition('bottom'))}
                >
                  <span className="menu-item-left">
                    <PanelBottom size={14} />
                    停靠在底部边框
                  </span>
                  {dockPosition === 'bottom' && (
                    <span className="menu-shortcut">当前</span>
                  )}
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(() => onChangeDockPosition('left'))}
                >
                  <span className="menu-item-left">
                    <PanelLeft size={14} />
                    停靠在左侧边框
                  </span>
                  {dockPosition === 'left' && (
                    <span className="menu-shortcut">当前</span>
                  )}
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(() => onChangeDockPosition('top'))}
                >
                  <span className="menu-item-left">
                    <PanelTop size={14} />
                    停靠在顶部边框
                  </span>
                  {dockPosition === 'top' && (
                    <span className="menu-shortcut">当前</span>
                  )}
                </button>

                <div className="menu-divider" />

                <button
                  className="menu-item"
                  onClick={() => runAndClose(onToggleDockCollapsed)}
                >
                  <span className="menu-item-left">
                    {dockCollapsed ? '展开资产栏' : '收起资产栏'}
                  </span>
                  <span className="menu-shortcut">Ctrl+B</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => runAndClose(onToggleTheme)}
                >
                  <span className="menu-item-left">
                    {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                    切换至{theme === 'dark' ? '浅色' : '深色暗房'}主题
                  </span>
                </button>
              </div>
            )}
          </div>
        </nav>
      </div>

      <div className="titlebar-center" title={projectPath || '未保存的新工程'}>
        <div className="project-pill">
          <span className="project-pill-name">
            {projectName || '未命名比对工程'}
          </span>
          {isDirty && <span className="dirty-dot" title="有未保存更改" />}
        </div>
      </div>

      <div className="titlebar-right">
        <div className="quick-actions">
          <button
            className="icon-btn"
            onClick={onSaveProject}
            title="保存工程 (Ctrl+S)"
          >
            <Save size={15} />
          </button>
          <button
            className="icon-btn"
            onClick={onToggleTheme}
            title={`切换${theme === 'dark' ? '浅色' : '深色'}主题`}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>

        <div className="window-controls">
          <button
            className="win-btn"
            onClick={() => window.api.minimizeWindow()}
            title="最小化"
          >
            <Minus size={14} />
          </button>
          <button
            className="win-btn"
            onClick={() => window.api.toggleMaximizeWindow()}
            title={isMaximized ? '还原' : '最大化'}
          >
            {isMaximized ? <Minimize2 size={13} /> : <Square size={12} />}
          </button>
          <button
            className="win-btn close"
            onClick={() => window.api.closeWindow()}
            title="关闭"
          >
            <X size={15} />
          </button>
        </div>
      </div>
    </header>
  );
};
