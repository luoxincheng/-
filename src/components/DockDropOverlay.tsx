import React from 'react';
import { Move } from 'lucide-react';
import { DockPosition } from '../types';

interface DockDropOverlayProps {
  activeTarget: DockPosition;
  pointerPos: { x: number; y: number };
}

const POSITION_LABEL: Record<DockPosition, string> = {
  left: '左侧边框',
  right: '右侧边框',
  top: '顶部边框',
  bottom: '底部边框',
};

export const DockDropOverlay: React.FC<DockDropOverlayProps> = ({
  activeTarget,
  pointerPos,
}) => {
  return (
    <>
      <div className="dock-overlay">
        <div
          className={`dock-preview-zone zone-left ${
            activeTarget === 'left' ? 'active' : ''
          }`}
        >
          停靠左侧
        </div>
        <div
          className={`dock-preview-zone zone-right ${
            activeTarget === 'right' ? 'active' : ''
          }`}
        >
          停靠右侧
        </div>
        <div
          className={`dock-preview-zone zone-top ${
            activeTarget === 'top' ? 'active' : ''
          }`}
        >
          停靠顶部
        </div>
        <div
          className={`dock-preview-zone zone-bottom ${
            activeTarget === 'bottom' ? 'active' : ''
          }`}
        >
          停靠底部
        </div>
      </div>

      <div
        className="dock-drag-ghost"
        style={{ left: pointerPos.x, top: pointerPos.y }}
      >
        <Move size={13} />
        松手停靠至：{POSITION_LABEL[activeTarget]}
      </div>
    </>
  );
};
