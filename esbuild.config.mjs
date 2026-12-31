import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import process from "process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { EXPECT } from "./scripts/bundle-freshness-expect.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(ROOT, "main.ts");
const OUTFILE = path.join(ROOT, "main.js");
const prod = process.argv[2] === "production";

// 【关键决策】2026-12-30
// 事故现象：entryPoints: ["main.ts"] 与 outfile: "main.js" 按 cwd 解析，而 bundle-webapp.mjs
//   已用 __dirname 钉死；从仓库外或别的 cwd 调本配置会找不到入口或把产物写到错误目录。
// 自我纠错：我原先沿用 esbuild 模板的相对路径，误以为调用方一定先 cd 到仓库根；
//   改为与 bundle-webapp.mjs 同源的 import.meta.url 绝对定位 + absWorkingDir。

/** 健康产物约 440KB（开发态含 inline sourcemap 更大）；半截/空文件必远低于此下限 */
const ARTIFACT_MIN_BYTES = 10 * 1024;
/** 关键实现字面量（与 check-bundle-freshness.mjs 共用唯一清单，见 scripts/bundle-freshness-expect.mjs） */
const REQUIRED_LITERALS = EXPECT["main.js"];

/**
 * 单份产物体检：返回问题列表（空数组 = 通过）。
 * 语法解析用 vm.Script 只编译不执行，能抓出「写入中断留下的半截 main.js」，
 * 正是 settings.json 事故同类的截断失效模式。
 */
export function checkArtifact(code, outfile = "main.js") {
  const issues = [];
  const bytes = Buffer.byteLength(code, "utf8");
  if (bytes === 0) issues.push("产物为空（0 字节）");
  else if (bytes < ARTIFACT_MIN_BYTES) issues.push(`产物异常偏小（${bytes} 字节 < ${ARTIFACT_MIN_BYTES}）`);
  try {
    new vm.Script(code, { filename: outfile });
  } catch (e) {
    issues.push(`JS 语法无效（${e.message}）`);
  }
  if (!code.includes("module.exports")) issues.push("缺少 CommonJS 导出（module.exports）");
  if (!code.includes('require("obsidian")')) issues.push('缺少 obsidian 依赖（require("obsidian")）');
  const missing = REQUIRED_LITERALS.filter((lit) => !code.includes(lit));
  if (missing.length) issues.push(`缺少关键实现字面量：${missing.join(", ")}`);
  return issues;
}

/**
 * onEnd 产物守卫：esbuild 报成功不等于产物可用，必须在落盘后立刻复核。
 *
 * 为什么用 throw 而不是往 result.errors push：esbuild 0.24 的 onEnd 里
 * push 错误只会打印诊断、build() 仍然 resolve（实测 exit 0 的假绿），
 * 只有 throw 才会让 Promise reject，配合下方 .catch(() => process.exit(1)) 真正阻断。
 */
const artifactGuard = {
  name: "bamboo-artifact-guard",
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) return; // 编译已失败，无需再检产物
      const outfile = build.initialOptions.outfile;
      let code;
      try {
        code = fs.readFileSync(outfile, "utf8");
      } catch (e) {
        throw new Error(`[artifact-guard] ${outfile} 不可读：${e.message}`);
      }
      const issues = checkArtifact(code, outfile);
      if (issues.length) {
        throw new Error(`[artifact-guard] ${outfile} 产物守卫失败：${issues.join("；")}`);
      }
      console.log(`[artifact-guard] ✅ ${outfile} 语法有效、标记齐全（${Buffer.byteLength(code, "utf8")} 字节）`);
    });
  },
};

/** 已知样本自检（AGENTS.md §2）：正例必须过，反例必须拦 */
function selfTest() {
  const valid =
    '"use strict";module.exports=require("obsidian");/* .corrupt- protocolVersion */' +
    " ".repeat(ARTIFACT_MIN_BYTES);
  const cases = [
    { name: "正常产物", code: valid, ok: true },
    { name: "空文件", code: "", ok: false },
    { name: "半截产物（语法错误）", code: valid.slice(0, 60), ok: false },
    { name: "体积异常偏小但语法完整", code: '"use strict";module.exports=require("obsidian");/* .corrupt- protocolVersion */', ok: false },
    { name: "缺 module.exports", code: valid.replace("module.exports=", ""), ok: false },
    { name: "缺 obsidian 依赖", code: valid.replace('require("obsidian")', "null"), ok: false },
    { name: "缺关键实现字面量", code: valid.replace("protocolVersion", ""), ok: false },
  ];
  const failures = [];
  for (const c of cases) {
    const issues = checkArtifact(c.code);
    if (c.ok ? issues.length > 0 : issues.length === 0) {
      failures.push(`${c.name}（期望 ${c.ok ? "通过" : "拦截"}，实际 ${issues.join("；") || "通过"}）`);
    }
  }
  if (failures.length) {
    console.error("[artifact-guard] ❌ 自检失败：\n  " + failures.join("\n  "));
    process.exit(1);
  }
  console.log(`[artifact-guard] ✅ 已知样本自检通过（${cases.length} 例）`);
}

if (process.argv[2] === "--self-test") {
  selfTest();
} else {
  esbuild
    .build({
      entryPoints: [ENTRY],
      absWorkingDir: ROOT,
      bundle: true,
      external: [
        "obsidian",
        "tls",
        "net",
      ],
      format: "cjs",
      target: "es2020",
      logLevel: "info",
      sourcemap: prod ? false : "inline",
      outfile: OUTFILE,
      minify: prod,
      plugins: [artifactGuard],
    })
    .catch((err) => {
      // onEnd 守卫抛出的错误不会被 esbuild 打印，必须自行输出，否则只剩无声 exit 1
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
