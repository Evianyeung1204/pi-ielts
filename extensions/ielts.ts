/**
 * IELTS Assistant Extension for Pi
 *
 * Provides:
 * - /ielts command with TUI menu
 * - /ielts-me command to view student profile
 * - remember tool: LLM writes persistent memory (with confidence + source)
 * - recall tool: LLM retrieves student memory (with staleness warnings)
 * - Auto-prune: cleans low-confidence stale entries on startup
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const MEMORY_DIR = join(homedir(), ".pi-ielts", "memory");
const CATEGORIES = [
  "profile",
  "reading-patterns",
  "listening-patterns",
  "writing-patterns",
  "speaking-materials",
  "insights",
] as const;

const STALE_DAYS = 180; // warn after 180 days
const PRUNE_DAYS = 90; // auto-remove low-confidence coach guesses after 90 days

const MAX_ENTRIES: Record<string, number> = {
  profile: 1, // single entry, overwritten by same-title update
  insights: 5, // keep last 5 review records
};
const DEFAULT_MAX_ENTRIES = 10;

// ── Session-level guardrails ──
let rememberCallCount = 0;
let recallCallCount = 0;
const MAX_REMEMBER_PER_SESSION = 10;
const MAX_RECALL_PER_SESSION = 20;

// ── Helpers ──

function ensureDir() {
  if (!existsSync(MEMORY_DIR)) mkdirSync(MEMORY_DIR, { recursive: true });
}

function filePath(category: string): string {
  return join(MEMORY_DIR, `${category}.md`);
}

function today(): string {
  return new Date().toISOString().split("T")[0];
}

// ── Memory entry format ──
//
// ## 2025-07-15 — Title
//
// **confidence:** high | **source:** user
// **tags:** #tag1 #tag2
//
// Content...
//
// ---
// *updated: 2025-07-15*

interface MemEntry {
  title: string;
  date: string;
  updated: string;
  confidence: "high" | "medium" | "low";
  source: "user" | "coach" | "observation";
  tags: string;
  content: string;
  category: string;
}

function makeEntry(
  title: string,
  content: string,
  tags: string[],
  confidence: string,
  source: string,
): string {
  const now = today();
  const tagStr = tags.map((t) => `#${t}`).join(" ");
  return [
    `## ${now} — ${title}`,
    "",
    `**confidence:** ${confidence} | **source:** ${source}`,
    `**tags:** ${tagStr}`,
    "",
    content,
    "",
    "---",
    `*updated: ${now}*`,
    "",
  ].join("\n");
}

function parseEntry(block: string, category: string): MemEntry | null {
  const titleMatch = block.match(/^## (\d{4}-\d{2}-\d{2}) — (.+)/m);
  if (!titleMatch) return null;

  const confMatch = block.match(/\*\*confidence:\*\*\s*(high|medium|low)/);
  const srcMatch = block.match(/\*\*source:\*\*\s*(user|coach|observation)/);
  const tagsMatch = block.match(/\*\*tags:\*\*\s*(.+)/);
  const updatedMatch = block.match(/\*updated:\s*(\d{4}-\d{2}-\d{2})\*/);

  // Extract content: everything after the tags line, before ---
  const tagsLineIdx = block.indexOf("**tags:**");
  let content = "";
  if (tagsLineIdx !== -1) {
    const afterTags = block.substring(tagsLineIdx);
    const newlineAfterTags = afterTags.indexOf("\n");
    if (newlineAfterTags !== -1) {
      let raw = afterTags.substring(newlineAfterTags + 1).trim();
      // Remove trailing --- and *updated:* lines
      raw = raw.replace(/\n---\n\*updated:.*\*$/s, "").replace(/\n---$/s, "").trim();
      content = raw;
    }
  }

  return {
    title: titleMatch[2],
    date: titleMatch[1],
    updated: updatedMatch ? updatedMatch[1] : titleMatch[1],
    confidence: (confMatch ? confMatch[1] : "medium") as MemEntry["confidence"],
    source: (srcMatch ? srcMatch[1] : "coach") as MemEntry["source"],
    tags: tagsMatch ? tagsMatch[1] : "",
    content,
    category,
  };
}

// ── CRUD ──

function rememberEntry(
  category: string,
  title: string,
  content: string,
  tags: string[],
  confidence: string,
  source: string,
) {
  ensureDir();
  const fp = filePath(category);
  const existing = existsSync(fp) ? readFileSync(fp, "utf-8") : "";

  // Parse existing entries
  const blocks = existing.split(/\n(?=## \d{4}-\d{2}-\d{2} — )/);
  const newParts: string[] = [];

  // Check tags overlap for fuzzy dedup (not just exact title match)
  const newTagSet = new Set(tags.map((t) => t.toLowerCase()));
  let replaced = false;

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const entry = parseEntry(trimmed, category);
    if (!entry) { newParts.push(trimmed); continue; }

    // Exact title match → replace
    if (entry.title === title) {
      newParts.push(
        makeEntry(title, content, tags, confidence, source).replace(/\n---\n.*$/s, ""),
      );
      replaced = true;
      continue;
    }

    // Fuzzy dedup: same category + ≥1 overlapping tags + similar title words → merge
    const existingTagSet = new Set(
      entry.tags.split(/\s+/).filter(Boolean).map((t) => t.replace("#", "").toLowerCase()),
    );
    const overlap = [...newTagSet].filter((t) => existingTagSet.has(t)).length;
    const titleWordsOverlap =
      title.toLowerCase().split(/\s+/).filter((w) =>
        entry.title.toLowerCase().includes(w) || w.length < 3,
      ).length;

    // Match if: ≥1 tag overlap AND (title match OR same confidence+source with ≥2 tag overlap)
    const titleContains =
      title.toLowerCase().includes(entry.title.toLowerCase()) ||
      entry.title.toLowerCase().includes(title.toLowerCase());
    const chars1 = new Set([...title.toLowerCase()]);
    const chars2 = new Set([...entry.title.toLowerCase()]);
    const shared = [...chars1].filter((c) => chars2.has(c)).length;
    const charOverlapRatio = shared / Math.max(chars1.size, 1);
    const minLen = Math.min(title.length, entry.title.length);
    const titleMatch = titleWordsOverlap >= 2 || titleContains || (charOverlapRatio > 0.6 && minLen > 2);
    // Strong tag match: same confidence+source AND ≥2 tag overlap (e.g., batch writes with different titles)
    const strongTagMatch = overlap >= 2 && entry.confidence === confidence && entry.source === source;

    if ((overlap >= 1 && titleMatch && entry.confidence === confidence && entry.source === source) || strongTagMatch) {
      // Merge: keep new content, note it's an update
      const mergedContent = `${content}\n\n> ⮑ 此条已合并旧记录（${entry.date}），模式已确认跨 session 重复出现。`;
      newParts.push(
        makeEntry(title, content, tags, confidence, source)
          .replace(/\n---\n.*$/s, "")
          .replace(content, mergedContent),
      );
      replaced = true;
      continue;
    }

    newParts.push(trimmed);
  }

  if (!replaced) {
    newParts.push(makeEntry(title, content, tags, confidence, source).replace(/\n---\n.*$/s, ""));
  }

  const output =
    newParts.join("\n\n---\n*updated: " + today() + "*\n\n") + "\n";
  writeFileSync(fp, output, "utf-8");

  // Enforce per-category capacity: trim oldest entries if over limit
  const cap = MAX_ENTRIES[category] ?? DEFAULT_MAX_ENTRIES;
  if (newParts.length > cap) {
    const trimmed = newParts.slice(-cap);
    const trimmedOutput =
      trimmed.join("\n\n---\n*updated: " + today() + "*\n\n") + "\n";
    writeFileSync(fp, trimmedOutput, "utf-8");
  }
}

function recallEntries(
  category?: string,
  query?: string,
  limit: number = 10,
): string {
  ensureDir();
  let result = "";

  // Always include profile first if it exists and not explicitly filtered out
  const profilePath = filePath("profile");
  if (category !== "profile" && existsSync(profilePath)) {
    result += "### 📋 学生画像\n\n" + readFileSync(profilePath, "utf-8").trim() + "\n\n";
  }

  // Determine which files to read
  let files: string[];
  if (category) {
    const fp = filePath(category);
    files = existsSync(fp) ? [category] : [];
  } else {
    files = CATEGORIES.filter((c) => c !== "profile" && existsSync(filePath(c)));
  }

  const allEntries: MemEntry[] = [];
  for (const cat of files) {
    const fp = filePath(cat);
    if (!existsSync(fp)) continue;
    const raw = readFileSync(fp, "utf-8");
    const blocks = raw.split(/\n(?=## \d{4}-\d{2}-\d{2} — )/);
    for (const block of blocks) {
      const entry = parseEntry(block.trim(), cat);
      if (entry) allEntries.push(entry);
    }
  }

  // Filter by query
  let filtered = allEntries;
  if (query) {
    const q = query.toLowerCase();
    filtered = allEntries.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.tags.toLowerCase().includes(q) ||
        e.content.toLowerCase().includes(q),
    );
  }

  // Sort by date desc, limit
  filtered.sort((a, b) => b.date.localeCompare(a.date));
  const limited = filtered.slice(0, limit);

  if (limited.length > 0) {
    const now = new Date();
    result += limited
      .map((e) => {
        const confIcon = { high: "🟢", medium: "🟡", low: "🔴" }[e.confidence];
        const srcLabel = { user: "学生自述", coach: "AI 诊断", observation: "客观观察" }[e.source];
        const ageDays = Math.floor(
          (now.getTime() - new Date(e.updated).getTime()) / 86400000,
        );
        const stale = ageDays > STALE_DAYS
          ? `\n⚠️ *此条目已 ${ageDays} 天未更新，可能已过时*`
          : "";

        return [
          `### ${e.date} — ${e.title}  [${e.category}]`,
          `${confIcon} ${e.confidence}  |  ${srcLabel}`,
          `**tags:** ${e.tags}`,
          "",
          e.content,
          stale,
        ].join("\n");
      })
      .join("\n\n---\n\n");
  } else if (!category && !query) {
    result += "*尚无练习记忆。这是第一次见面，请通过对话建立学生画像。*";
  }

  return result.trim();
}

function pruneMemories() {
  ensureDir();
  const now = new Date();
  let prunedCount = 0;

  for (const cat of CATEGORIES) {
    const fp = filePath(cat);
    if (!existsSync(fp)) continue;
    const raw = readFileSync(fp, "utf-8");
    const blocks = raw.split(/\n(?=## \d{4}-\d{2}-\d{2} — )/);
    const kept: string[] = [];

    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      const entry = parseEntry(trimmed, cat);
      if (!entry) { kept.push(trimmed); continue; }

      const ageDays = Math.floor(
        (now.getTime() - new Date(entry.updated).getTime()) / 86400000,
      );

      // Prune rule: low-confidence AI guesses untouched for > PRUNE_DAYS
      if (
        entry.confidence === "low" &&
        entry.source === "coach" &&
        ageDays > PRUNE_DAYS
      ) {
        prunedCount++;
        continue;
      }

      kept.push(trimmed);
    }

    if (prunedCount > 0) {
      const output = kept.join("\n\n") + (kept.length > 0 ? "\n" : "");
      if (output.trim()) {
        writeFileSync(fp, output, "utf-8");
      } else {
        // All entries pruned, keep the file with a placeholder
        writeFileSync(fp, "", "utf-8");
      }
    }
  }

  return prunedCount;
}

// ── Extension ──

export default function (pi: ExtensionAPI) {
  // ── remember tool ──
  pi.registerTool({
    name: "remember",
    label: "Remember",
    description:
      "将练习中的重要发现写入持久记忆。必须标注置信度和来源：用户明确表达的才是 high/user；AI 诊断判断标 medium/coach；可客观验证的标 high/observation。",
    promptSnippet:
      "Write insights to persistent memory with confidence and source labels.",
    promptGuidelines: [
      "Use remember sparingly — only for patterns worth carrying forward.",
      "Confidence: high = user explicitly stated this or it's objectively verifiable; medium = coach's diagnostic judgment; low = speculation, needs validation.",
      "Source: user = student stated it directly; coach = your diagnostic conclusion; observation = you observed it in their output and it's verifiable.",
      "Never store low-confidence coach speculation as if it were fact.",
      "A user saying 'my target is 7.0' → confidence: high, source: user.",
      "You diagnosing 'TR is weak because arguments lack examples' → confidence: medium, source: coach.",
      "Memory capacity is limited: profile holds 1 entry (update, don't create new), insights holds 5, other categories hold 10. Update existing entries by reusing the same title rather than creating new ones. When a category is full, oldest entries are auto-deleted.",
    ],
    parameters: Type.Object({
      category: Type.String({
        description:
          "记忆类别: profile | reading-patterns | listening-patterns | writing-patterns | speaking-materials | insights",
      }),
      title: Type.String({
        description: "记忆标题。同标题或高度相似标题会自动合并而非新增。",
      }),
      content: Type.String({
        description:
          "记忆正文。写清楚发现了什么 + 为什么重要。不要流水账。",
      }),
      tags: Type.Array(Type.String(), {
        description: "标签列表（不含 #），用于检索和去重。≥2 个标签重叠的条目会被自动合并。",
      }),
      confidence: Type.String({
        description:
          "可信度: high (用户明确表达或可客观验证) | medium (AI 诊断判断) | low (推测，需后续验证)",
      }),
      source: Type.String({
        description:
          "来源: user (学生直接陈述) | coach (AI 教练的诊断结论) | observation (客观可验证的观察)",
      }),
    }),
    async execute(_toolCallId, params) {
      rememberCallCount++;
      if (rememberCallCount > MAX_REMEMBER_PER_SESSION) {
        return {
          content: [{ type: "text", text: `本会话 remember 已达上限 (${MAX_REMEMBER_PER_SESSION})，请精简记忆或下次继续。` }],
          details: {},
        };
      }
      const { category, title, content, tags, confidence, source } = params;
      if (!CATEGORIES.includes(category as any)) {
        return {
          content: [
            {
              type: "text",
              text: `无效类别 "${category}"。可用: ${CATEGORIES.join(", ")}`,
            },
          ],
          details: {},
        };
      }
      const conf = ["high", "medium", "low"].includes(confidence)
        ? confidence
        : "medium";
      const src = ["user", "coach", "observation"].includes(source)
        ? source
        : "coach";
      rememberEntry(category, title, content, tags, conf, src);
      return {
        content: [
          {
            type: "text",
            text: `已保存：${title} [${category}] ${{
              high: "🟢", medium: "🟡", low: "🔴",
            }[conf]} ${src}`,
          },
        ],
        details: {},
      };
    },
  });

  // ── recall tool ──
  pi.registerTool({
    name: "recall",
    label: "Recall",
    description:
      "检索学生记忆。返回的每条记忆标注置信度（🟢高 🟡中 🔴低）和来源（学生自述/AI诊断/客观观察），超过 180 天未更新的标记为可能过时。",
    promptSnippet:
      "Retrieve student memory with confidence levels and staleness warnings.",
    promptGuidelines: [
      "Call recall at the start of every coaching session.",
      "Pay attention to confidence: 🟢high = reliable, 🟡medium = coach judgment (use but verify), 🔴low = speculation (treat as hypothesis only).",
      "Check source: '学生自述' > '客观观察' > 'AI诊断' in terms of authority.",
      "⚠️ stale warnings mean the data may no longer be valid; ask the student before relying on it.",
    ],
    parameters: Type.Object({
      category: Type.Optional(
        Type.String({
          description:
            "可选：限定类别。不填返回全部。",
        }),
      ),
      query: Type.Optional(
        Type.String({
          description: "可选：模糊搜索关键词，匹配标题、标签、正文",
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "最大返回条数，默认 10",
        }),
      ),
    }),
    async execute(_toolCallId, params) {
      recallCallCount++;
      if (recallCallCount > MAX_RECALL_PER_SESSION) {
        return {
          content: [{ type: "text", text: `本会话 recall 已达上限 (${MAX_RECALL_PER_SESSION})，请基于已有记忆继续教学。` }],
          details: {},
        };
      }
      const result = recallEntries(
        params.category || undefined,
        params.query || undefined,
        params.limit || 10,
      );
      return {
        content: [{ type: "text", text: result }],
        details: {},
      };
    },
  });

  // ── /ielts command ──
  pi.registerCommand("ielts", {
    description: "IELTS 教练 — 选择听说读写模块，auto 模式让教练自主引导",
    async handler(_args, ctx) {
      const choice = await ctx.ui.select("选择练习模块", [
        { key: "reading", label: "📖 阅读 (Reading)" },
        { key: "listening", label: "🎧 听力 (Listening)" },
        { key: "writing", label: "✍️ 写作 (Writing)" },
        { key: "speaking", label: "🎤 口语 (Speaking)" },
        { key: "auto", label: "🤖 教练模式（让 AI 自主引导）" },
      ]);

      if (!choice) return;

      const prompts: Record<string, string> = {
        reading:
          "/skill:ielts-reading 我来练阅读。请先 recall 我的阅读薄弱点，有侧重地帮我。",
        listening:
          "/skill:ielts-listening 我来练听力。请先 recall 我的听力薄弱点，有侧重地帮我。",
        writing:
          "/skill:ielts-writing 我来练写作。请先 recall 我的写作薄弱点和目标分数，有侧重地帮我。",
        speaking:
          "/skill:ielts-speaking 我来练口语。请先 recall 我的素材库和目标分数，有侧重地帮我。",
        auto: "/skill:ielts 我来了。请先 recall 我的整体情况，然后引导我。",
      };

      ctx.ui.notify(
        `已选择：${choice === "auto" ? "教练模式" : choice}`,
        "info",
      );
      await ctx.sendUserMessage(prompts[choice] || prompts.auto);
    },
  });

  // ── /ielts-me command ──
  pi.registerCommand("ielts-me", {
    description: "查看教练对你的画像——目标、薄弱点、素材库、复盘记录",
    async handler(_args, ctx) {
      ensureDir();
      const data = recallEntries(undefined, undefined, 15);
      if (!data || data === "") {
        ctx.ui.notify("还没有记录。先练一次吧！", "info");
        return;
      }
      if (ctx.hasUI) {
        await ctx.sendUserMessage(
          "请帮我展示以下画像，简洁可读，不需要分析或建议：\n\n" + data,
        );
      } else {
        console.log(data);
      }
    },
  });

  // ── /ielts-bug command ──
  pi.registerCommand("ielts-bug", {
    description: "报告问题：保存当前记忆快照 + 问题描述",
    async handler(_args, ctx) {
      const desc = await ctx.ui.prompt("描述一下刚才遇到的问题：");
      if (!desc) return;

      const BUG_DIR = join(homedir(), ".pi-ielts", "bugs");
      mkdirSync(BUG_DIR, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const bugFile = join(BUG_DIR, `${ts}.md`);

      // Snapshot all memory
      let snapshot = "";
      for (const cat of CATEGORIES) {
        const fp = filePath(cat);
        if (existsSync(fp)) {
          snapshot += `\n### ${cat}\n\n${readFileSync(fp, "utf-8")}\n`;
        }
      }

      const bugReport = [
        `# Bug Report — ${ts}`,
        "",
        `**描述：** ${desc}`,
        "",
        `**remember 调用次数：** ${rememberCallCount} / ${MAX_REMEMBER_PER_SESSION}`,
        `**recall 调用次数：** ${recallCallCount} / ${MAX_RECALL_PER_SESSION}`,
        "",
        "## 记忆快照",
        snapshot || "(无记忆)",
      ].join("\n");

      writeFileSync(bugFile, bugReport, "utf-8");
      ctx.ui.notify(`问题已记录：${bugFile}`, "info");
    },
  });

  // ── Startup: ensure dir + reset counters + prune stale entries ──
  pi.on("session_start", async (_event, ctx) => {
    rememberCallCount = 0;
    recallCallCount = 0;
    ensureDir();
    const pruned = pruneMemories();
    if (pruned > 0 && ctx.hasUI) {
      ctx.ui.notify(
        `已清理 ${pruned} 条过期低置信度记忆`,
        "info",
      );
    }
    ctx.ui.setStatus("ielts", "IELTS 教练就绪 | /ielts  |  /ielts-me  |  /ielts-bug");
  });
}
