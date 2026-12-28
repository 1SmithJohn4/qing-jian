#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const raw = process.argv[2];
if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) {
  console.error('用法: npm run version:bump -- <纯数字版本号，例如 0.7.1>');
  process.exit(1);
}

const version = raw;
const root = process.cwd();

// 1. package.json
const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.version = version;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

// 2. index.html
const htmlPath = path.join(root, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const nextHtml = html.replace(
  /<span class="version-tag">[^<]*<\/span>/,
  `<span class="version-tag">${version}</span>`,
);
if (nextHtml === html && !html.includes(`<span class="version-tag">${version}</span>`)) {
  console.warn('警告: 未在 index.html 找到 .version-tag');
} else {
  fs.writeFileSync(htmlPath, nextHtml);
}

// 3. android/app/build.gradle (同步 versionName，并自增 versionCode 确保可覆盖安装)
const gradlePath = path.join(root, 'android/app/build.gradle');
let gradle = fs.readFileSync(gradlePath, 'utf8');
const codeMatch = gradle.match(/versionCode\s+(\d+)/);
if (!codeMatch) {
  console.error('错误: 未在 android/app/build.gradle 找到 versionCode');
  process.exit(1);
}
const nextCode = Number(codeMatch[1]) + 1;
gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${nextCode}`);
gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${version}"`);
fs.writeFileSync(gradlePath, gradle);

console.log(`已同步更新版本号 -> ${version} (Android versionCode: ${codeMatch[1]} -> ${nextCode})`);
console.log('已更新: package.json, index.html, android/app/build.gradle');
