/**
 * @jest-environment jsdom
 */
// 香道从「画中卷」功能选择浮层拆为悬浮菜单独立按钮的回归锁。
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

let actions = {};
global.ActionDispatcher = {
  register: () => {},
  registerMany: (map) => { actions = Object.assign(actions, map); },
};
const { Handlers } = loadModule('handlers/handlers.js', ['Handlers']);
const { ScrollFeaturePicker } = loadModule('handlers/scrollFeaturePicker.js', ['ScrollFeaturePicker']);

test('悬浮菜单有独立「香道」按钮，画中卷入口仍在', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'index.html'), 'utf8');
  expect(html).toMatch(/data-action="fab-incense"[^>]*aria-label="香道"/);
  expect(html).toMatch(/data-action="fab-scroll"[^>]*aria-label="画中卷"/);
});

test('画中卷功能选择浮层不再包含香道，香道走 choose 直达', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'scrollFeaturePicker.js'), 'utf8');
  expect(src).not.toMatch(/\{\s*key:\s*'incense'/);
  expect(typeof ScrollFeaturePicker.choose).toBe('function');
  // 浮层副标题向用户说明香道迁移去向
  expect(src).toContain('香道已移至悬浮菜单独立按钮');
  // 「更多意境·敬请期待」占位行已删除（含配套 CSS）
  expect(src).not.toMatch(/\{\s*key:\s*'more'/);
  expect(src).not.toContain('敬请期待');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'scroll-overlay.css'), 'utf8');
  expect(css).not.toContain('scroll-pick-lock');
  expect(css).not.toContain('.scroll-pick-card.is-placeholder');

  const pending = {};
  const openLeft = jest.fn();
  global.StorageAdapter = { set: (k, v) => { pending[k] = v; } };
  global.storageManager = { openScrollLeftSidebar: openLeft, openScrollView: jest.fn() };
  const openSpy = jest.spyOn(ScrollFeaturePicker, 'open').mockImplementation(() => {});
  try {
    actions['fab-incense']();
    expect(openSpy).not.toHaveBeenCalled();
    expect(pending.scrollFeaturePending).toBe('incense');
    expect(openLeft).toHaveBeenCalledWith('incense');
  } finally {
    openSpy.mockRestore();
  }
});

test('画中卷入口仍打开功能选择浮层，不直接打开香道', () => {
  const openSpy = jest.spyOn(ScrollFeaturePicker, 'open').mockImplementation(() => {});
  const chooseSpy = jest.spyOn(ScrollFeaturePicker, 'choose').mockImplementation(() => {});
  try {
    actions['fab-scroll']();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(chooseSpy).not.toHaveBeenCalled();
  } finally {
    openSpy.mockRestore();
    chooseSpy.mockRestore();
  }
});
