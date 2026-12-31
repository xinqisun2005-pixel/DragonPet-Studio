import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { AppConfig, BrowserEngineType } from '../../shared/types';
import { isPathInsideAnyDir } from './fileWorkspaceManager';

export type BrowserConfirmFn = (details: {
  action: string;
  url: string;
  hostname: string;
  detail: string;
}) => Promise<boolean>;

export interface BrowserConsoleLog {
  type: string;
  text: string;
  timestamp: number;
}

const LOCAL_SAFE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function findBrowserExecutable(engine: BrowserEngineType): {
  exePath: string | null;
  label: string;
} {
  if (process.platform === 'win32') {
    const edgePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    const chromePaths = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')
    ];

    const primary = engine === 'chrome' ? chromePaths : edgePaths;
    const secondary = engine === 'chrome' ? edgePaths : chromePaths;

    const hit1 = primary.find((p) => p && existsSync(p));
    if (hit1) {
      return { exePath: hit1, label: engine === 'chrome' ? 'Google Chrome' : 'Microsoft Edge' };
    }
    const hit2 = secondary.find((p) => p && existsSync(p));
    if (hit2) {
      return { exePath: hit2, label: engine === 'chrome' ? 'Microsoft Edge' : 'Google Chrome' };
    }
  }
  return { exePath: null, label: engine };
}

export function extractAllowedBrowserHosts(config: AppConfig): Set<string> {
  const hosts = new Set<string>(LOCAL_SAFE_HOSTS);
  for (const item of config.agent?.appWhitelist ?? []) {
    if (!item.enabled) continue;
    const target = item.target.trim().replace(/^["']+|["']+$/g, '');
    if (/^https?:\/\//i.test(target)) {
      try {
        const u = new URL(target);
        const h = u.hostname.toLowerCase();
        hosts.add(h);
        if (h.startsWith('www.')) hosts.add(h.slice(4));
      } catch {
        // Ignore invalid whitelist URL
      }
    }
  }
  return hosts;
}

export function isHostWhitelisted(hostname: string, allowedHosts: Set<string>): boolean {
  const h = hostname.toLowerCase();
  if (allowedHosts.has(h)) return true;
  for (const allowed of allowedHosts) {
    if (!LOCAL_SAFE_HOSTS.has(allowed) && h.endsWith(`.${allowed}`)) {
      return true;
    }
  }
  return false;
}

export class BrowserAutomationManager {
  private readonly profileRootDir: string;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private currentEngine: BrowserEngineType = 'edge';
  private consoleLogs: BrowserConsoleLog[] = [];
  private pageErrors: string[] = [];

  constructor(profileRootDir: string) {
    this.profileRootDir = profileRootDir;
  }

  private async ensurePage(engine: BrowserEngineType): Promise<{ page: Page; browserLabel: string }> {
    if (this.context && this.page && !this.page.isClosed() && this.currentEngine === engine) {
      return {
        page: this.page,
        browserLabel: engine === 'chrome' ? 'Google Chrome' : 'Microsoft Edge'
      };
    }

    if (this.context && this.currentEngine !== engine) {
      await this.close();
    }

    const { exePath, label } = findBrowserExecutable(engine);
    if (!exePath) {
      throw new Error('未在本机找到 Microsoft Edge 或 Google Chrome，请确认已安装其中之一。');
    }

    const profileDir = path.join(this.profileRootDir, `profile-${engine}`);
    await fs.mkdir(profileDir, { recursive: true });

    // Lazy require playwright-core so app startup remains instant when browser tools aren't used
    const { chromium } = await import('playwright-core');
    const ctx = await chromium.launchPersistentContext(profileDir, {
      executablePath: exePath,
      headless: false,
      viewport: { width: 1280, height: 800 },
      args: ['--no-first-run', '--no-default-browser-check']
    });

    this.context = ctx;
    this.currentEngine = engine;
    const existing = ctx.pages()[0];
    this.page = existing ?? (await ctx.newPage());
    this.attachPageListeners(this.page);

    ctx.on('close', () => {
      if (this.context === ctx) {
        this.context = null;
        this.page = null;
      }
    });

    return { page: this.page, browserLabel: label };
  }

  private attachPageListeners(page: Page): void {
    this.consoleLogs = [];
    this.pageErrors = [];
    page.on('console', (msg) => {
      const type = msg.type();
      if (type === 'error' || type === 'warning') {
        this.consoleLogs.push({
          type,
          text: msg.text().slice(0, 300),
          timestamp: Date.now()
        });
        if (this.consoleLogs.length > 30) {
          this.consoleLogs = this.consoleLogs.slice(-30);
        }
      }
    });
    page.on('pageerror', (err) => {
      this.pageErrors.push(err.message.slice(0, 300));
      if (this.pageErrors.length > 20) {
        this.pageErrors = this.pageErrors.slice(-20);
      }
    });
  }

  private async verifyUrlPolicy(
    rawUrl: string,
    actionLabel: string,
    detail: string,
    config: AppConfig,
    confirmFn: BrowserConfirmFn
  ): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const trimmed = rawUrl.trim();
    let targetUrl = trimmed;

    // Allow opening local HTML files strictly inside authorized search/draft dirs
    if (
      !trimmed.startsWith('http://') &&
      !trimmed.startsWith('https://') &&
      !trimmed.startsWith('file://')
    ) {
      if (path.isAbsolute(trimmed) && existsSync(trimmed)) {
        const roots = [
          ...(config.agent.allowedSearchDirs ?? []),
          config.agent.draftsDir
        ].filter(Boolean);
        if (!isPathInsideAnyDir(trimmed, roots)) {
          return {
            ok: false,
            error: `安全沙箱拦截：本地文件「${trimmed}」不在已授权目录或草稿目录内。`
          };
        }
        targetUrl = `file:///${path.resolve(trimmed).replace(/\\/g, '/')}`;
      } else {
        targetUrl = `https://${trimmed}`;
      }
    }

    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return { ok: false, error: `无效的网址或路径：${rawUrl}` };
    }

    if (parsed.protocol === 'file:') {
      const decodedPath = decodeURIComponent(parsed.pathname).replace(/^\/([a-zA-Z]:)/, '$1');
      const roots = [
        ...(config.agent.allowedSearchDirs ?? []),
        config.agent.draftsDir
      ].filter(Boolean);
      if (!isPathInsideAnyDir(decodedPath, roots)) {
        return {
          ok: false,
          error: '安全沙箱拦截：禁止浏览器打开授权目录之外的本地 file:// 文件。'
        };
      }
      return { ok: true, url: parsed.toString() };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        error: `安全拦截：仅允许 http/https 或授权本地 HTML（拒绝 ${parsed.protocol}）。`
      };
    }

    const allowedHosts = extractAllowedBrowserHosts(config);
    if (isHostWhitelisted(parsed.hostname, allowedHosts)) {
      return { ok: true, url: parsed.toString() };
    }

    const approved = await confirmFn({
      action: actionLabel,
      url: parsed.toString(),
      hostname: parsed.hostname,
      detail
    });
    if (!approved) {
      return {
        ok: false,
        error: `用户拒绝了浏览器访问非白名单域名「${parsed.hostname}」的请求。`
      };
    }

    return { ok: true, url: parsed.toString() };
  }

  async openUrl(
    rawUrl: string,
    config: AppConfig,
    confirmFn: BrowserConfirmFn
  ): Promise<{
    ok: boolean;
    url?: string;
    title?: string;
    browser?: string;
    textExcerpt?: string;
    consoleErrors?: string[];
    error?: string;
  }> {
    const policy = await this.verifyUrlPolicy(
      rawUrl,
      '打开外部网页',
      `Agent 请求在隔离浏览器中打开：${rawUrl}`,
      config,
      confirmFn
    );
    if (!policy.ok) return { ok: false, error: policy.error };

    const { page, browserLabel } = await this.ensurePage(config.agent.browserEngine || 'edge');
    this.consoleLogs = [];
    this.pageErrors = [];

    await page.goto(policy.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(450);

    const title = await page.title().catch(() => '');
    const textExcerpt = await page
      .evaluate<string>(
        `(() => (document.body && document.body.innerText ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 2200))()`
      )
      .catch(() => '');

    return {
      ok: true,
      url: page.url(),
      title,
      browser: browserLabel,
      textExcerpt,
      consoleErrors: [
        ...this.pageErrors,
        ...this.consoleLogs.filter((l) => l.type === 'error').map((l) => l.text)
      ].slice(0, 10)
    };
  }

  async inspectPage(): Promise<{
    ok: boolean;
    url?: string;
    title?: string;
    textExcerpt?: string;
    interactiveElements?: Array<{ tag: string; text: string; selector: string }>;
    consoleErrors?: string[];
    consoleWarnings?: string[];
    error?: string;
  }> {
    if (!this.page || this.page.isClosed()) {
      return {
        ok: false,
        error: '当前没有已打开的自动化浏览器页面，请先调用 browser_open_url 打开目标网页。'
      };
    }

    const title = await this.page.title().catch(() => '');
    const inspected = await this.page
      .evaluate<{
        text: string;
        elements: Array<{ tag: string; text: string; selector: string }>;
      }>(`(() => {
        const text = (document.body && document.body.innerText ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 2600);
        const nodes = Array.from(document.querySelectorAll('a, button, input, textarea, select, [role="button"]')).slice(0, 35);
        const elements = nodes.map((el) => {
          const tag = el.tagName.toLowerCase();
          const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 48);
          const id = el.getAttribute('id');
          const name = el.getAttribute('name');
          const selector = id ? '#' + id : name ? tag + '[name="' + name + '"]' : label ? tag + ':has-text("' + label.slice(0, 20).replace(/"/g, '') + '")' : tag;
          return { tag, text: label, selector };
        }).filter((e) => e.text || e.selector.startsWith('#') || e.selector.includes('[name='));
        return { text, elements: elements.slice(0, 25) };
      })()`)
      .catch(() => ({ text: '', elements: [] }));

    return {
      ok: true,
      url: this.page.url(),
      title,
      textExcerpt: inspected.text,
      interactiveElements: inspected.elements,
      consoleErrors: [
        ...this.pageErrors,
        ...this.consoleLogs.filter((l) => l.type === 'error').map((l) => l.text)
      ].slice(0, 12),
      consoleWarnings: this.consoleLogs
        .filter((l) => l.type === 'warning')
        .map((l) => l.text)
        .slice(0, 8)
    };
  }

  async clickOrFill(params: {
    action: 'click' | 'fill' | 'press_enter';
    selector?: string;
    text?: string;
    value?: string;
    config: AppConfig;
    confirmFn: BrowserConfirmFn;
  }): Promise<{ ok: boolean; url?: string; title?: string; detail?: string; error?: string }> {
    const { action, selector, text, value, config, confirmFn } = params;
    if (!this.page || this.page.isClosed()) {
      return {
        ok: false,
        error: '当前没有已打开的自动化浏览器页面，请先调用 browser_open_url。'
      };
    }

    const currentUrl = this.page.url();
    const policy = await this.verifyUrlPolicy(
      currentUrl,
      action === 'fill' ? '在网页中输入内容' : '点击网页元素',
      `目标元素: ${selector || text || '当前焦点'}${value ? ` | 输入值: ${value.slice(0, 60)}` : ''}`,
      config,
      confirmFn
    );
    if (!policy.ok) return { ok: false, error: policy.error };

    try {
      const locator = selector
        ? this.page.locator(selector).first()
        : text
          ? this.page.getByText(text, { exact: false }).first()
          : null;

      if (action === 'click') {
        if (!locator) return { ok: false, error: '点击操作需要提供 selector 或 text。' };
        await locator.click({ timeout: 6000 });
        await this.page.waitForTimeout(400);
        return {
          ok: true,
          url: this.page.url(),
          title: await this.page.title().catch(() => ''),
          detail: `已点击 ${selector || text}`
        };
      }

      if (action === 'fill') {
        if (!locator) return { ok: false, error: '填表操作需要提供 selector 或 text。' };
        await locator.fill(value ?? '', { timeout: 6000 });
        return {
          ok: true,
          url: this.page.url(),
          title: await this.page.title().catch(() => ''),
          detail: `已填写 ${selector || text}`
        };
      }

      if (action === 'press_enter') {
        if (locator) {
          await locator.press('Enter', { timeout: 5000 });
        } else {
          await this.page.keyboard.press('Enter');
        }
        await this.page.waitForTimeout(600);
        return {
          ok: true,
          url: this.page.url(),
          title: await this.page.title().catch(() => ''),
          detail: '已按下回车键'
        };
      }

      return { ok: false, error: `不支持的浏览器操作：${action}` };
    } catch (err) {
      return {
        ok: false,
        error: `页面交互失败：${err instanceof Error ? err.message.slice(0, 180) : String(err)}`
      };
    }
  }

  async capturePageScreenshot(): Promise<{
    ok: boolean;
    dataUrl?: string;
    url?: string;
    title?: string;
    error?: string;
  }> {
    if (!this.page || this.page.isClosed()) {
      return {
        ok: false,
        error: '当前没有已打开的自动化浏览器页面，请先调用 browser_open_url。'
      };
    }
    const buf = await this.page.screenshot({ type: 'jpeg', quality: 78 });
    return {
      ok: true,
      dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
      url: this.page.url(),
      title: await this.page.title().catch(() => '')
    };
  }

  async close(): Promise<void> {
    const ctx = this.context;
    this.context = null;
    this.page = null;
    if (ctx) {
      await ctx.close().catch(() => {});
    }
  }
}
