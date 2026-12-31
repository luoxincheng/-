export function buildImageUrl(
  filePath: string | null,
  version = 0,
  mode: 'proxy' | 'full' = 'full',
  maxEdge = 2560
): string | null {
  if (!filePath) return null;
  return `imgfile://local/?path=${encodeURIComponent(
    filePath
  )}&mode=${mode}&max=${maxEdge}&v=${version}`;
}

export function buildThumbUrl(
  filePath: string | null,
  version = 0,
  width = 320
): string | null {
  if (!filePath) return null;
  return `imgthumb://local/?path=${encodeURIComponent(
    filePath
  )}&w=${width}&v=${version}`;
}

export function normalizeKey(filePath: string): string {
  return filePath.replace(/\//g, '\\').toLowerCase();
}

export function samePath(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (!a || !b) return false;
  return normalizeKey(a) === normalizeKey(b);
}

export function getBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const INTERNAL_DRAG_MIME = 'application/x-lumendiff-asset';
