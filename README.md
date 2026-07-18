<p align="center">
  <img src="https://img.shields.io/badge/Pi-Plugin-6366f1?style=flat-square" alt="Pi Plugin">
  <img src="https://img.shields.io/badge/IELTS-Coach-10b981?style=flat-square" alt="IELTS Coach">
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License">
</p>

<h3 align="center">不是题库。不是批改工具。是教练。</h3>
<p align="center">
  每一次练习之后，它都会记得你上次错在哪。<br>
  跨模块对比之后，它会告诉你听力和阅读可能是同一个根因。<br>
  它不编题、不走流水线、不在第一次见面就让你填表。
</p>

---

## 这是什么

一个运行在终端里的 IELTS AI 教练。基于 [Pi Coding Agent](https://github.com/earendil-works/pi-coding-agent)，拥有跨 session 的持久记忆和独立的复盘分析能力。

你给它题目，它分析你；你练得多了，它记住你的模式；练习积累到一定程度，它跨模块做根因诊断。

**没有题库。** 剑桥真题满大街都是，你需要的是一个看见你的人。

## 快速开始

```bash
# 1. 装 Pi
npm install -g @earendil-works/pi-coding-agent

# 2. 装教练
pi install git:github.com/Evianyeung1204/pi-ielts
export PATH="$HOME/pi-ielts/bin:$PATH"

# 3. 开始
ielts
```

终端里输入 `ielts` 回车，教练就绪。

## 能做什么

| 你说 | 它做 |
|------|------|
| "帮我准备雅思" | 问目标分数，等你给材料，边练边发现弱点 |
| "改这篇 Task 2" | 四维评分（TR/CC/LR/GRA），指出根因，给出可执行的下一步 |
| "我阅读不好" | 追问具体卡点——题型？时间？定位？——而不是泛泛给建议 |
| "给我一道真题" | 拒绝。引导你自己找剑桥真题 |
| "做一次复盘" | 退出教练，跑 `ielts-review`，它独立读全部记忆产出跨模块诊断 |

## 记忆系统

教练能在不同 session 之间记住你。记忆文件存放在 `~/.pi-ielts/memory/`，首次练习时自动创建，无需手动操作。

| 文件 | 内容 |
|------|------|
| `profile.md` | 学生画像：目标分、弱点汇总、复盘发现 |
| `reading-patterns.md` | 阅读薄弱模式（T/F/NG 混淆、定位偏差等） |
| `listening-patterns.md` | 听力薄弱模式（信号词、归属偏移等） |
| `writing-patterns.md` | 写作薄弱模式（TR/CC/LR/GRA 维度问题） |
| `speaking-materials.md` | 口语素材库与表达习惯记录 |
| `insights.md` | 历次复盘摘要（最多保留 5 条） |

记忆管理机制：

- **自动筛选**——不是所有对话都记。LLM 自己判断什么值得沉淀
- **置信度标注**——学生自述的是 🟢high，AI 诊断的是 🟡medium，推测的是 🔴low
- **去重合并**——同一个薄弱点反复出现不新建条目，自动合并并标注"已复现"
- **容量上限**——profile 1 条、insights 5 条、其余类别各 10 条，超限自动删最旧
- **自动淘汰**——低置信度 AI 推测 90 天未验证自动清理

## 复盘 & 报告

独立进程。跟教练不在同一个 session 里运行——这确保了分析不受教学上下文的锚定影响。

```bash
ielts-review
```

流程：读全部记忆 → 跨模块交叉分析 → 产出报告 → 更新画像。报告文件保存在 `~/.pi-ielts/reports/`，以日期命名（如 `2026-07-15.md`）。

数据不够时会诚实拒绝："再练 2-3 次后复盘更有价值。"

## 报告问题

对话中遇到教练行为异常时，用 `/ielts-bug` 记录：

```
/ielts-bug
```

它会弹窗让你描述问题，然后自动保存当前全部记忆快照 + 问题描述到 `~/.pi-ielts/bugs/`。事后看快照定位根因。

三个目录都是首次使用时自动创建，不用手动建。

## 文件结构

```
pi-ielts/
├── bin/                         入口脚本
│   ├── ielts                    教练入口
│   └── ielts-review             复盘入口
├── extensions/ielts.ts          记忆工具 + 护栏
├── skills/                      教练知识库
│   ├── ielts/                   总教练
│   ├── ielts-reading/           阅读参考手册
│   ├── ielts-listening/         听力参考手册
│   ├── ielts-writing/           写作参考手册
│   ├── ielts-speaking/          口语参考手册
│   └── ielts-review/            复盘流程
├── SYSTEM.md                    系统提示（替换 Pi 默认）
├── SYSTEM_REVIEW.md             复盘系统提示
└── package.json
```

## 注意

- 口语只处理文本，不处理音频
- 听力分析需提供文字稿
- 阅读分析需提供完整文章原文
- 教练不编造题目——它没有题库，也不假装有
