#!/usr/bin/env node
// 用 StudyMate 自己的 parseLesson 校验一份课件：格式、题库锚点对账、配图存在性。
//
// 用法：
//   node validate-lesson.mjs <课件.md> [大纲标题] [节点 id]
//
// 环境变量：
//   SM_PACKAGE  StudyMate 包目录；不设时按当前工作区里已安装的 studymate-dsh 找，
//               再不行用 DSH 档位下的默认安装位置。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/** 找到 StudyMate 包目录（要有 lib/core/lesson.ts）。 */
function resolvePackage() {
  if (process.env.SM_PACKAGE) return process.env.SM_PACKAGE;
  const candidates = [
    path.join(process.cwd(), 'node_modules', 'studymate-dsh'),
    path.join(process.env.HOME ?? '', '.dsh', 'profiles', 'desktop', 'node_modules', 'studymate-dsh'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'lib', 'core', 'lesson.ts'))) return dir;
  }
  throw new Error('找不到 StudyMate 包目录：设 SM_PACKAGE 指向它的安装位置');
}

const [lessonPath, outlineTitle, nodeId] = process.argv.slice(2);
if (!lessonPath) {
  console.error('usage: node validate-lesson.mjs <课件.md> [大纲标题] [节点 id]');
  process.exit(2);
}

const PKG = resolvePackage();
await import(path.join(PKG, 'bin/typescript-runtime.mjs'));
const { parseLesson } = await import(path.join(PKG, 'lib/core/lesson.ts'));

const src = fs.readFileSync(lessonPath, 'utf8');
const poolFile = lessonPath.replace(/\.md$/, '.quiz.json');
const poolPresent = fs.existsSync(poolFile);
const poolRaw = poolPresent ? fs.readFileSync(poolFile, 'utf8') : undefined;

const res = parseLesson(src, path.basename(lessonPath), {
  pool: poolRaw ? JSON.parse(poolRaw) : null,
  poolFile: path.basename(poolFile),
  poolPresent,
  poolRaw,
  outlineTitle,
  nodeId,
  checkFigureSrc: (s) => (fs.existsSync(path.resolve(path.dirname(lessonPath), s)) ? null : `图片文件不存在：${s}`),
});

console.log(JSON.stringify({
  file: path.basename(lessonPath),
  errors: res.errors,
  notes: res.notes,
  anchors: res.flags.referencedAnchors,
  hasMath: res.flags.hasMath,
  reconciliation: res.reconciliation,
}, null, 1));
process.exit(res.errors.length ? 1 : 0);
