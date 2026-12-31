import * as fs from 'fs';
import * as path from 'path';
import * as archiverModule from 'archiver';
import { CompareGroup, HistoryPair, ProjectFileData, RelativeProjectPaths } from './types';

function toPosixRelative(fromDir: string, targetPath: string): string | null {
  try {
    const rel = path.relative(fromDir, path.resolve(targetPath));
    // 跨盘符（Windows 下 path.relative 会返回绝对路径）不存无效相对路径
    if (!rel || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  } catch {
    return null;
  }
}

function resolveWithFallback(
  absPath: string | null | undefined,
  relPath: string | null | undefined,
  projectDir: string
): { resolved: string | null; relinked: boolean } {
  if (absPath && fs.existsSync(absPath)) {
    return { resolved: path.resolve(absPath), relinked: false };
  }
  if (relPath) {
    const candidate = path.resolve(projectDir, relPath.split('/').join(path.sep));
    if (fs.existsSync(candidate)) {
      return { resolved: candidate, relinked: true };
    }
  }
  return { resolved: absPath || null, relinked: false };
}

/**
 * 为工程文件注入跨设备相对路径元数据（保存时调用）
 */
export function attachRelativePaths(
  projectFilePath: string,
  data: ProjectFileData
): ProjectFileData {
  const projectDir = path.dirname(path.resolve(projectFilePath));

  const relativePaths: RelativeProjectPaths = {
    leftImage: data.leftImage ? toPosixRelative(projectDir, data.leftImage) : null,
    rightImage: data.rightImage ? toPosixRelative(projectDir, data.rightImage) : null,
    directories: (data.directories || []).map((d) => toPosixRelative(projectDir, d) || ''),
    pinnedFiles: (data.pinnedFiles || []).map((f) => toPosixRelative(projectDir, f) || ''),
    ...(Array.isArray(data.customAssetOrder) && data.customAssetOrder.length > 0
      ? {
          customAssetOrder: data.customAssetOrder.map(
            (f) => toPosixRelative(projectDir, f) || ''
          ),
        }
      : {}),
    compareGroups: (data.compareGroups || []).map((g) => ({
      id: g.id,
      leftImage: g.leftImage ? toPosixRelative(projectDir, g.leftImage) : null,
      rightImage: g.rightImage ? toPosixRelative(projectDir, g.rightImage) : null,
      splitPosition: typeof g.splitPosition === 'number' ? g.splitPosition : 50,
    })),
    history: (data.history || []).map((h) => ({
      id: h.id,
      leftImage: h.leftImage ? toPosixRelative(projectDir, h.leftImage) : null,
      rightImage: h.rightImage ? toPosixRelative(projectDir, h.rightImage) : null,
      timestamp: h.timestamp,
    })),
    imageHistory: (data.imageHistory || []).map((p) => toPosixRelative(projectDir, p) || ''),
  };

  return {
    ...data,
    version: 2,
    relativePaths,
  };
}

/**
 * 打开工程时自动执行绝对路径优先 + 相对路径无缝重连
 */
export function resolveProjectPathsOnLoad(
  projectFilePath: string,
  raw: ProjectFileData
): {
  data: ProjectFileData;
  relinkedCount: number;
  missingFiles: string[];
  missingDirs: string[];
} {
  const projectDir = path.dirname(path.resolve(projectFilePath));
  const rel = raw.relativePaths;
  let relinkedCount = 0;
  const missingFileSet = new Map<string, string>();
  const missingDirSet = new Map<string, string>();

  const trackMissingFile = (p: string | null) => {
    if (p && !fs.existsSync(p)) {
      missingFileSet.set(p.toLowerCase(), p);
    }
  };
  const trackMissingDir = (d: string | null) => {
    if (d && !fs.existsSync(d)) {
      missingDirSet.set(d.toLowerCase(), d);
    }
  };

  const leftRes = resolveWithFallback(raw.leftImage, rel?.leftImage, projectDir);
  if (leftRes.relinked) relinkedCount++;
  trackMissingFile(leftRes.resolved);

  const rightRes = resolveWithFallback(raw.rightImage, rel?.rightImage, projectDir);
  if (rightRes.relinked) relinkedCount++;
  trackMissingFile(rightRes.resolved);

  const directories = (raw.directories || []).map((d, idx) => {
    const r = resolveWithFallback(d, rel?.directories?.[idx], projectDir);
    if (r.relinked) relinkedCount++;
    const finalDir = r.resolved || d;
    trackMissingDir(finalDir);
    return finalDir;
  });

  const pinnedFiles = (raw.pinnedFiles || []).map((f, idx) => {
    const r = resolveWithFallback(f, rel?.pinnedFiles?.[idx], projectDir);
    if (r.relinked) relinkedCount++;
    const finalFile = r.resolved || f;
    trackMissingFile(finalFile);
    return finalFile;
  });

  const customAssetOrder = Array.isArray(raw.customAssetOrder)
    ? raw.customAssetOrder.map((f, idx) => {
        const r = resolveWithFallback(f, rel?.customAssetOrder?.[idx], projectDir);
        if (r.relinked) relinkedCount++;
        return r.resolved || f;
      })
    : undefined;

  const compareGroups: CompareGroup[] | undefined = Array.isArray(raw.compareGroups)
    ? raw.compareGroups.slice(0, 12).map((g, idx) => {
        const relG = rel?.compareGroups?.[idx];
        const l = resolveWithFallback(g.leftImage, relG?.leftImage, projectDir);
        const r = resolveWithFallback(g.rightImage, relG?.rightImage, projectDir);
        if (l.relinked) relinkedCount++;
        if (r.relinked) relinkedCount++;
        trackMissingFile(l.resolved);
        trackMissingFile(r.resolved);
        return {
          id: g.id || `group-${idx + 1}`,
          ...(g.name ? { name: g.name } : {}),
          leftImage: l.resolved,
          rightImage: r.resolved,
          splitPosition: typeof g.splitPosition === 'number' ? g.splitPosition : 50,
        };
      })
    : undefined;

  const history: HistoryPair[] = (raw.history || []).map((h, idx) => {
    const relH = rel?.history?.[idx];
    const l = resolveWithFallback(h.leftImage, relH?.leftImage, projectDir);
    const r = resolveWithFallback(h.rightImage, relH?.rightImage, projectDir);
    if (l.relinked) relinkedCount++;
    if (r.relinked) relinkedCount++;
    trackMissingFile(l.resolved);
    trackMissingFile(r.resolved);
    return {
      ...h,
      leftImage: l.resolved,
      rightImage: r.resolved,
    };
  });

  const imageHistory = (raw.imageHistory || []).map((p, idx) => {
    const r = resolveWithFallback(p, rel?.imageHistory?.[idx], projectDir);
    if (r.relinked) relinkedCount++;
    const finalImg = r.resolved || p;
    trackMissingFile(finalImg);
    return finalImg;
  });

  return {
    relinkedCount,
    missingFiles: Array.from(missingFileSet.values()),
    missingDirs: Array.from(missingDirSet.values()),
    data: {
      ...raw,
      leftImage: leftRes.resolved,
      rightImage: rightRes.resolved,
      ...(compareGroups ? { compareGroups } : {}),
      directories,
      pinnedFiles,
      ...(customAssetOrder ? { customAssetOrder } : {}),
      history,
      imageHistory,
    },
  };
}

/**
 * 给定一个新的父目录，递归扫描并按文件名智能匹配找回所有断链文件与目录
 */
export function batchRelinkMissingResources(
  searchRootDir: string,
  missingFiles: string[],
  missingDirs: string[]
): {
  fileMapping: Record<string, string>;
  dirMapping: Record<string, string>;
  matchedFileCount: number;
  matchedDirCount: number;
} {
  const root = path.resolve(searchRootDir);
  const fileIndex = new Map<string, string[]>();
  const dirIndex = new Map<string, string[]>();

  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const baseLower = path.basename(dir).toLowerCase();
    const dList = dirIndex.get(baseLower) || [];
    dList.push(dir);
    dirIndex.set(baseLower, dList);

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        const list = fileIndex.get(lowerName) || [];
        list.push(full);
        fileIndex.set(lowerName, list);
      }
    }
  };

  walk(root, 0);

  const fileMapping: Record<string, string> = {};
  let matchedFileCount = 0;
  for (const oldPath of missingFiles) {
    const baseName = path.basename(oldPath).toLowerCase();
    const candidates = fileIndex.get(baseName);
    if (!candidates || candidates.length === 0) continue;
    // 如果同名多个，优先选父目录名也一致的那个
    const oldParent = path.basename(path.dirname(oldPath)).toLowerCase();
    const best =
      candidates.find(
        (c) => path.basename(path.dirname(c)).toLowerCase() === oldParent
      ) || candidates[0];
    fileMapping[oldPath] = best;
    matchedFileCount++;
  }

  const dirMapping: Record<string, string> = {};
  let matchedDirCount = 0;
  for (const oldDir of missingDirs) {
    const baseName = path.basename(oldDir).toLowerCase();
    const candidates = dirIndex.get(baseName);
    if (candidates && candidates.length > 0) {
      dirMapping[oldDir] = candidates[0];
      matchedDirCount++;
    }
  }

  return { fileMapping, dirMapping, matchedFileCount, matchedDirCount };
}

/**
 * 打包便携工程（.zip 含所有图片资源 + 相对路径重写后的 .imgcmp）
 */
export async function exportPortableProjectZip(
  zipOutputPath: string,
  projectName: string,
  data: ProjectFileData,
  assetFilePaths: string[]
): Promise<{ fileCount: number; zipPath: string }> {
  // 收集全部需要打包的去重图片文件
  const uniqueFiles = new Map<string, string>(); // lowerAbs -> absPath
  const collect = (p: string | null | undefined) => {
    if (!p) return;
    const abs = path.resolve(p);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      uniqueFiles.set(abs.toLowerCase(), abs);
    }
  };

  collect(data.leftImage);
  collect(data.rightImage);
  for (const g of data.compareGroups || []) {
    collect(g.leftImage);
    collect(g.rightImage);
  }
  for (const p of data.pinnedFiles || []) collect(p);
  for (const p of data.imageHistory || []) collect(p);
  for (const h of data.history || []) {
    collect(h.leftImage);
    collect(h.rightImage);
  }
  for (const p of assetFilePaths || []) collect(p);

  // 为每张图片分配在 zip 内的唯一相对路径 assets/xxx.png
  const usedNames = new Set<string>();
  const absToZipRel = new Map<string, string>();
  for (const [key, absPath] of uniqueFiles.entries()) {
    const ext = path.extname(absPath);
    const base = path.basename(absPath, ext);
    let candidate = `${base}${ext}`;
    let counter = 1;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${base}_${counter}${ext}`;
      counter++;
    }
    usedNames.add(candidate.toLowerCase());
    absToZipRel.set(key, `assets/${candidate}`);
  }

  const mapToRel = (p: string | null | undefined): string | null => {
    if (!p) return null;
    return absToZipRel.get(path.resolve(p).toLowerCase()) || null;
  };

  const portableName = (projectName || 'LumenDiff工程').replace(/[\\/:*?"<>|]/g, '_');

  const portableProject: ProjectFileData = {
    ...data,
    version: 2,
    name: portableName,
    updatedAt: new Date().toISOString(),
    leftImage: mapToRel(data.leftImage),
    rightImage: mapToRel(data.rightImage),
    ...(Array.isArray(data.compareGroups)
      ? {
          compareGroups: data.compareGroups.slice(0, 12).map((g) => ({
            ...g,
            leftImage: mapToRel(g.leftImage),
            rightImage: mapToRel(g.rightImage),
          })),
        }
      : {}),
    directories: uniqueFiles.size > 0 ? ['assets'] : [],
    pinnedFiles: (data.pinnedFiles || [])
      .map(mapToRel)
      .filter((x): x is string => Boolean(x)),
    ...(Array.isArray(data.customAssetOrder) && data.customAssetOrder.length > 0
      ? {
          customAssetOrder: data.customAssetOrder
            .map(mapToRel)
            .filter((x): x is string => Boolean(x)),
        }
      : {}),
    history: (data.history || []).map((h) => ({
      ...h,
      leftImage: mapToRel(h.leftImage),
      rightImage: mapToRel(h.rightImage),
    })),
    imageHistory: (data.imageHistory || [])
      .map(mapToRel)
      .filter((x): x is string => Boolean(x)),
    relativePaths: {
      leftImage: mapToRel(data.leftImage),
      rightImage: mapToRel(data.rightImage),
      ...(Array.isArray(data.compareGroups)
        ? {
            compareGroups: data.compareGroups.slice(0, 12).map((g) => ({
              id: g.id,
              leftImage: mapToRel(g.leftImage),
              rightImage: mapToRel(g.rightImage),
              splitPosition: typeof g.splitPosition === 'number' ? g.splitPosition : 50,
            })),
          }
        : {}),
      directories: uniqueFiles.size > 0 ? ['assets'] : [],
      pinnedFiles: (data.pinnedFiles || [])
        .map(mapToRel)
        .filter((x): x is string => Boolean(x)),
      ...(Array.isArray(data.customAssetOrder) && data.customAssetOrder.length > 0
        ? {
            customAssetOrder: data.customAssetOrder
              .map(mapToRel)
              .filter((x): x is string => Boolean(x)),
          }
        : {}),
      history: (data.history || []).map((h) => ({
        id: h.id,
        leftImage: mapToRel(h.leftImage),
        rightImage: mapToRel(h.rightImage),
        timestamp: h.timestamp,
      })),
      imageHistory: (data.imageHistory || [])
        .map(mapToRel)
        .filter((x): x is string => Boolean(x)),
    },
  };

  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(zipOutputPath);
    const createArchiver = (
      (archiverModule as any).default || archiverModule
    ) as (format: 'zip', options?: { zlib?: { level?: number } }) => archiverModule.Archiver;
    const archive = createArchiver('zip', { zlib: { level: 5 } });

    output.on('close', () => resolve());
    output.on('error', reject);
    archive.on('error', reject);

    archive.pipe(output);

    // 写入便携 .imgcmp 工程文件
    archive.append(JSON.stringify(portableProject, null, 2), {
      name: `${portableName}.imgcmp`,
    });

    // 写入所有引用的图像资产
    for (const [key, absPath] of uniqueFiles.entries()) {
      const zipRel = absToZipRel.get(key)!;
      archive.file(absPath, { name: zipRel });
    }

    archive.finalize();
  });

  return { fileCount: uniqueFiles.size, zipPath: zipOutputPath };
}
