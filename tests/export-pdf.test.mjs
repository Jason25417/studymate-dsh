/**
 * 「导出 PDF」的行为测试。
 *
 * client.js 是一整份浏览器 bundle，但导出这一段是纯 DOM 逻辑，所以这里用一套
 * 手写的假 DOM/window 把工厂物化出来，直接调 `__test.exportLessonToPdf`，
 * 检查它到底做了哪几件事（克隆、挂载、换标题、调打印、打印完收干净）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib/client.js'), 'utf8');

/** 造一个够用的假元素。 */
function makeElement(tag = 'div') {
  const element = {
    tagName: tag.toUpperCase(),
    children: [],
    removed: false,
    id: '',
    dataset: {},
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; },
    remove() { this.removed = true; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); },
    cloneNode() {
      const copy = makeElement(this.tagName);
      copy.children = this.children.map((child) => {
        const cloned = typeof child.cloneNode === 'function' ? child.cloneNode() : child;
        if (cloned && typeof cloned === 'object') cloned.parentElement = copy;
        return cloned;
      });
      return copy;
    },
    querySelectorAll(selector) {
      if (selector !== 'button') return [];
      const found = [];
      const walk = (node) => { for (const child of node.children) { if (child.tagName === 'BUTTON') found.push(child); walk(child); } };
      walk(this);
      return found;
    },
  };
  return element;
}

/**
 * 物化 client.js 的工厂，拿回插件定义。
 * @param overrides - `{ doc, win }`，覆盖默认的假 DOM
 */
function loadClient(overrides = {}) {
  let definition = null;
  const body = overrides.body ?? makeElement('body');
  const head = makeElement('head');
  const doc = {
    title: 'DeepSeek Harness',
    body,
    head,
    querySelector(selector) {
      if (selector === '.smb-doc') return overrides.docElement ?? null;
      // 样式注入会先问一句「这份 CSS 挂过没有」：这里永远回答没有（每个用例都是新页面）
      return null;
    },
    getElementById(id) { return body.children.find((child) => child.id === id) ?? null; },
    createElement(tag) { const el = makeElement(tag); return el; },
    ...overrides.doc,
  };
  const win = {
    print() { win.printed += 1; },
    printed: 0,
    listeners: {},
    addEventListener(type, fn) { (win.listeners[type] ??= []).push(fn); },
    removeEventListener(type, fn) { win.listeners[type] = (win.listeners[type] ?? []).filter((f) => f !== fn); },
    setTimeout(fn) { win.timers.push(fn); return win.timers.length; },
    timers: [],
    requestAnimationFrame(fn) { return fn(); },
    ...overrides.win,
  };
  const reactStub = {
    createElement: () => null,
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useSyncExternalStore: (_s, get) => get(),
  };
  // 同一份 window 既当全局、又当模块登记口：导出函数读的是工厂作用域里的 window
  win.__ModuleLoader__ = { load: (spec) => { definition = spec.factory(() => reactStub); } };
  const run = new Function('window', 'document', 'navigator', 'localStorage', 'requestAnimationFrame', source);
  run(win, doc, {}, { getItem: () => null, setItem: () => {} }, win.requestAnimationFrame);
  return { definition, doc, win, body };
}

test('按钮与导出函数都在（源码级）', () => {
  assert.match(source, /'data-proto': 'lesson-export-pdf'/);
  assert.match(source, /function exportLessonToPdf\(subject, node\)/);
  assert.match(source, /导出 PDF/);
});

test('导出：克隆正文、挂到 body、换标题、调打印', () => {
  const docElement = makeElement('article');
  docElement.appendChild(makeElement('h1'));
  const button = makeElement('button');
  docElement.appendChild(button);
  const { definition, doc, win, body } = loadClient({ docElement });

  const failure = definition.__test.exportLessonToPdf({ name: '示例科目 C' }, { number: 12, title: '指针与数组' });
  assert.equal(failure, null);
  assert.equal(win.printed, 1, '要真的调一次系统打印');

  const holder = body.children.find((child) => child.id === 'smb-print-root');
  assert.ok(holder, '要在 body 下挂一份打印用的克隆');
  const cloned = holder.children[0];
  assert.equal(cloned.tagName, 'ARTICLE');
  assert.equal(cloned.querySelectorAll('button').length, 0, '克隆里的按钮要摘掉（纸上没有可点的东西）');
  assert.equal(doc.title, '示例科目 C · 第 12 课 · 指针与数组', '标题用作 PDF 默认文件名');
});

test('打印结束后清理：标题还原、克隆移除', () => {
  const docElement = makeElement('article');
  const { definition, doc, win, body } = loadClient({ docElement });
  definition.__test.exportLessonToPdf({ name: 'X' }, { number: 1, title: 'Y' });
  assert.equal(body.children.length, 1);
  // 模拟浏览器打印完成后触发的 afterprint
  for (const listener of win.listeners.afterprint ?? []) listener();
  assert.equal(body.children.length, 0, '克隆体必须被删掉');
  assert.equal(doc.title, 'DeepSeek Harness', '标题必须还原');
});

test('没有正文时明确报错，不假装导出成功', () => {
  const { definition, win } = loadClient({ docElement: null });
  const failure = definition.__test.exportLessonToPdf({ name: 'X' }, { number: 1, title: 'Y' });
  assert.match(failure, /找不到课件正文/);
  assert.equal(win.printed, 0);
});
