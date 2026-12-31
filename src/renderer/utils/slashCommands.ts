import { SkillEntry } from '../../shared/types';

export interface SlashCommandOption {
  command: string; // without leading slash, e.g. "plan" or "grill-me"
  label: string;
  description: string;
  kind: 'builtin' | 'skill';
  badge: string;
}

export const BUILTIN_SLASH_COMMANDS: SlashCommandOption[] = [
  {
    command: 'plan',
    label: '/plan',
    description: '开启分步规划模式（先输出方案与风险，确认后再动手）',
    kind: 'builtin',
    badge: '规划'
  },
  {
    command: 'new',
    label: '/new',
    description: '新建一段干净的对话会话',
    kind: 'builtin',
    badge: '会话'
  },
  {
    command: 'clear',
    label: '/clear',
    description: '清空当前对话的上下文历史',
    kind: 'builtin',
    badge: '会话'
  },
  {
    command: 'compact',
    label: '/compact',
    description: '用大模型压缩总结当前长对话，节省上下文 Token',
    kind: 'builtin',
    badge: '压缩'
  },
  {
    command: 'workspace',
    label: '/workspace',
    description: '选择并绑定当前工作区文件夹',
    kind: 'builtin',
    badge: '工作区'
  },
  {
    command: 'screen',
    label: '/screen',
    description: '一键全屏截屏识错（弹出缩略图预览确认）',
    kind: 'builtin',
    badge: '视觉'
  },
  {
    command: 'snip',
    label: '/snip',
    description: '交互式框选屏幕区域截图识错',
    kind: 'builtin',
    badge: '视觉'
  },
  {
    command: 'skills',
    label: '/skills',
    description: '列出当前已扫描加载的所有外部 Agent Skills',
    kind: 'builtin',
    badge: '技能'
  },
  {
    command: 'help',
    label: '/help',
    description: '显示全部内置默认指令与已加载技能清单',
    kind: 'builtin',
    badge: '帮助'
  }
];

export function getAllSlashOptions(skills: SkillEntry[]): SlashCommandOption[] {
  const enabledSkills: SlashCommandOption[] = skills
    .filter((s) => s.enabled)
    .map((s) => ({
      command: s.name,
      label: `/${s.name}`,
      description: s.description,
      kind: 'skill',
      badge: 'Skill'
    }));
  return [...enabledSkills, ...BUILTIN_SLASH_COMMANDS];
}

export function filterSlashOptions(
  rawInput: string,
  skills: SkillEntry[]
): SlashCommandOption[] {
  const trimmed = rawInput.trimStart();
  if (!trimmed.startsWith('/')) return [];
  const token = trimmed.slice(1).split(/\s+/)[0].toLowerCase();
  const all = getAllSlashOptions(skills);
  if (!token) return all;
  return all.filter(
    (opt) =>
      opt.command.toLowerCase().includes(token) ||
      opt.description.toLowerCase().includes(token)
  );
}

export function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatInlineMarkdown(rawLine: string): string {
  let s = escapeHtml(rawLine);
  // Inline code
  s = s.replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>');
  // Bold
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return s;
}

/**
 * Clean, zero-dependency, XSS-safe Markdown renderer for the Studio conversation stream.
 */
export function renderSafeMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const htmlParts: string[] = [];
  let inCode = false;
  let codeLang = '';
  let codeBuffer: string[] = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      htmlParts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      htmlParts.push('</ol>');
      inOl = false;
    }
  };

  for (const line of lines) {
    const fence = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fence) {
      if (!inCode) {
        closeLists();
        inCode = true;
        codeLang = fence[1] || '';
        codeBuffer = [];
      } else {
        const langTag = codeLang
          ? `<div class="md-code-lang">${escapeHtml(codeLang)}</div>`
          : '';
        htmlParts.push(
          `<div class="md-code-block">${langTag}<pre><code>${escapeHtml(
            codeBuffer.join('\n')
          )}</code></pre></div>`
        );
        inCode = false;
        codeLang = '';
        codeBuffer = [];
      }
      continue;
    }

    if (inCode) {
      codeBuffer.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }

    const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      closeLists();
      const level = heading[1].length;
      htmlParts.push(`<h${level + 2} class="md-h">${formatInlineMarkdown(heading[2])}</h${level + 2}>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push('<ul class="md-list">');
        inUl = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push('<ol class="md-list">');
        inOl = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p class="md-p">${formatInlineMarkdown(line)}</p>`);
  }

  if (inCode) {
    htmlParts.push(
      `<div class="md-code-block"><pre><code>${escapeHtml(codeBuffer.join('\n'))}</code></pre></div>`
    );
  }
  closeLists();
  return htmlParts.join('\n');
}
