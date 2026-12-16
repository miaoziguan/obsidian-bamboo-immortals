# 构建指南

## 快速开始

```bash
npm install     # 安装依赖
bash sync.sh    # 类型检查 → 编译 → 打包 → 同步到 Obsidian（不跑 eslint / 各闸门）
npm run preflight  # 全量门禁：lint / tsc / 各闸门（提交与发版前必须）
```

## 分步执行

```bash
# 1. 类型检查（sync.sh 用 -skipLibCheck）
npx tsc --noEmit -skipLibCheck

# 2. 代码检查（含 --report-unused-disable-directives）
npm run lint

# 3. 编译插件 TypeScript
node esbuild.config.mjs production

# 4. 打包 webapp JS（生成自包含 app.html / scroll.html / archive.html / module.html）
node scripts/bundle-webapp.mjs

# 5. 同步到 Obsidian 插件目录
# （sync.sh 用 cp 复制 main.js / manifest.json / versions.json / styles.css 与 webapp/）
```

## 新增前端模块

1. 在 `webapp/assets/scripts/` 下创建 `.js` 文件
2. 在入口模板（`webapp/index.html` 或各 `*-src.html`）中添加
   `<script type="module" src="assets/scripts/新功能.js?__BUILD__"></script>`
3. 若新模块在文件尾挂载了 `window.X`，运行 `node scripts/check-window-globals.mjs --update`
   刷新 `docs/window-globals.md`，否则 preflight 的 window-globals 闸门会失败
4. 运行 `bash sync.sh`

`bundle-webapp.mjs` 按入口模板的 `<script>` 声明顺序扫描并打包，CSS 与 bundle 一起内联进自包含页面。

## 运行测试

```bash
npm run test:host    # 宿主 TypeScript 测试（Vitest）
npm run test         # 前端 JavaScript 测试（Jest + jsdom）
```

## CI/CD

推送版本 tag（不带 `v` 前缀，须与 `manifest.json` 版本一致）触发 GitHub Actions 的 `release.yml`：
```bash
./release.sh         # 推荐：自动 bump 版本、构建、提交、打 tag、推送、建 GitHub Release
# 或手动：只推当前 tag，勿用 --tags 误推历史 tag
# git push origin <version>
```
