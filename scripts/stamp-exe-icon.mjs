import path from 'path';
import fs from 'fs';
import { rcedit } from 'rcedit';

const root = process.cwd();
const targets = [
  path.join(root, 'release', 'win-unpacked', 'LumenDiff.exe'),
  path.join(root, 'LumenDiff.exe'),
];
const iconPath = path.join(root, 'build', 'icon.ico');

if (!fs.existsSync(iconPath)) {
  console.error('未找到专属图标 ICO：', iconPath);
  process.exit(1);
}

async function run() {
  for (const exePath of targets) {
    if (!fs.existsSync(exePath)) continue;
    await rcedit(exePath, {
      icon: iconPath,
      'version-string': {
        CompanyName: 'LumenDiff',
        FileDescription: 'LumenDiff 图像比对桌面应用',
        ProductName: 'LumenDiff',
        InternalName: 'LumenDiff',
        OriginalFilename: 'LumenDiff.exe',
        LegalCopyright: 'Copyright © 2026 LumenDiff',
      },
      'file-version': '1.1.0',
      'product-version': '1.1.0',
    });
    console.log('Successfully embedded custom UI icon and metadata into:', exePath);
  }
}

run().catch((err) => {
  console.error('rcedit failed:', err);
  process.exit(1);
});
