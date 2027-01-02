# 资源生命周期闸门基线（check-lifecycle.mjs 生成）

两条规则（监听三元组对称性 / 手势三通道）的静态基线。
运行 `node scripts/check-lifecycle.mjs` 校验；`--update` 重新生成本块。

<!-- AUTO-GENERATED:lifecycle START -->

### 基线：未解绑的 document/window 级监听（add 有而 remove 无）

> 规则 A：新增即 preflight 失败。清理后 `node scripts/check-lifecycle.mjs --update` 收紧基线。

- webapp/assets/scripts/handlers/fabManager.js :: document|mouseup|onEnd|bub
- webapp/assets/scripts/handlers/fabManager.js :: document|touchend|onEnd|bub
- webapp/assets/scripts/handlers/fabManager.js :: window|orientationchange|update|bub
- webapp/assets/scripts/handlers/fabManager.js :: window|resize|update|bub
- webapp/assets/scripts/handlers/features/editorSession.js :: document|pointerdown|onToolDown|cap
- webapp/assets/scripts/handlers/features/editorSession.js :: document|selectionchange|onSel|bub
- webapp/assets/scripts/handlers/features/materialMarket.js :: window|pointercancel|end|bub
- webapp/assets/scripts/handlers/features/materialMarket.js :: window|pointerup|end|bub
- webapp/assets/scripts/handlers/moduleManager.js :: document|DOMContentLoaded|boot|bub
- webapp/assets/scripts/handlers/scrollFeaturePicker.js :: document|keydown|overlay._onKey|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|mousemove|onMove|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|mouseup|onUp|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|touchend|onUp|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|touchmove|onMove|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|contextmenu|onContext|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|keydown|onKey|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|touchend|onTouchEnd|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|touchmove|onTouchMove|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|touchstart|onTouchStart|bub
- webapp/assets/scripts/modules/theme-effects.js :: document|visibilitychange|sync|bub
- webapp/assets/scripts/renderers/renderers.js :: window|resize|invalidateHoverRect|bub
- webapp/assets/scripts/renderers/renderers.js :: window|scroll|invalidateHoverRect|cap
- webapp/assets/scripts/state/store.js :: document|visibilitychange|this._flushHandler|bub
- webapp/assets/scripts/state/store.js :: window|pagehide|this._flushHandler|bub
- webapp/assets/scripts/utils/NoisePanel.js :: document|click|this._outsideClickHandler|bub
- webapp/assets/scripts/utils/confirmDialog.js :: document|keydown|trapHandler|cap

### 基线：幽灵移除（remove 有而 add 无；跨文件/条件注册，人工复核）

- webapp/assets/scripts/handlers/features/editorSession.js :: document|pointerdown|card._toolDocHandler|cap
- webapp/assets/scripts/handlers/features/editorSession.js :: document|selectionchange|card._editSelHandler.doc|bub
- webapp/assets/scripts/handlers/features/editorSession.js :: document|selectionchange|h.doc|bub
- webapp/assets/scripts/handlers/features/materialMarket.js :: window|pointercancel|this._onShelfDragEnd|bub
- webapp/assets/scripts/handlers/features/materialMarket.js :: window|pointerup|this._onShelfDragEnd|bub
- webapp/assets/scripts/handlers/features/typewriterFeature.js :: document|keydown|this._pngMenuDocHandler|cap
- webapp/assets/scripts/handlers/features/typewriterFeature.js :: document|keydown|this._selKeyHandler|bub
- webapp/assets/scripts/handlers/features/typewriterFeature.js :: document|pointerdown|this._cardSearchDocOff|cap
- webapp/assets/scripts/handlers/features/typewriterFeature.js :: document|pointerdown|this._pngMenuDocHandler|cap
- webapp/assets/scripts/handlers/scrollFeaturePicker.js :: document|keydown|this._el._onKey|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|mousemove|this._onFirebrandMove|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|mouseup|this._onFirebrandUp|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|touchend|this._onFirebrandUp|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|touchmove|this._onFirebrandMove|bub
- webapp/assets/scripts/handlers/scrollManager.js :: document|visibilitychange|this._onVisibility|bub
- webapp/assets/scripts/handlers/scrollManager.js :: window|message|this._onThemeMessage|bub
- webapp/assets/scripts/handlers/weatherModal.js :: document|click|outsideClose|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|contextmenu|h.onContext|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|keydown|h.onKey|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|touchend|h.onTouchEnd|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|touchmove|h.onTouchMove|bub
- webapp/assets/scripts/modules/bamboo-garden.js :: document|touchstart|h.onTouchStart|bub
- webapp/assets/scripts/modules/theme-effects.js :: document|visibilitychange|this._onVisibility|bub
- webapp/assets/scripts/services/ViewportCuller.js :: document|pointerdown|card._toolDocHandler|cap
- webapp/assets/scripts/services/ViewportCuller.js :: document|selectionchange|card._editSelHandler.doc|bub
- webapp/assets/scripts/utils/confirmDialog.js :: document|keydown|dialog._focusTrapHandler|cap

### 基线：手势三通道不完整（有 pointermove+pointerup 但缺 pointercancel）

> 规则 B：新增即 preflight 失败。

（空）

<!-- AUTO-GENERATED:lifecycle END -->
