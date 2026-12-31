import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const root = process.cwd();
const svgPath = path.join(root, 'assets', 'icon.svg');
const buildDir = path.join(root, 'build');
const publicDir = path.join(root, 'public');

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(publicDir, { recursive: true });

const svgBuf = fs.readFileSync(svgPath);

async function run() {
  // 高清 512x512 主 PNG（供窗口任务栏、UI 标题栏、打包器使用）
  const icon512Path = path.join(buildDir, 'icon.png');
  await sharp(svgBuf, { density: 300 })
    .resize(512, 512)
    .png({ compressionLevel: 9 })
    .toFile(icon512Path);

  fs.copyFileSync(icon512Path, path.join(publicDir, 'icon.png'));

  // 生成多分辨率 PNG 帧用于打包无锯齿 Windows .ico
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngBuffers = [];
  for (const s of sizes) {
    const buf = await sharp(svgBuf, { density: 300 })
      .resize(s, s, { fit: 'contain', kernel: sharp.kernel.lanczos3 })
      .png({ compressionLevel: 9 })
      .toBuffer();
    pngBuffers.push(buf);
  }

  const icoBuf = await pngToIco(pngBuffers);
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuf);
  console.log('Generated build/icon.ico, build/icon.png, public/icon.png successfully.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
