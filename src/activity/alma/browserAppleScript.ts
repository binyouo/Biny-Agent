// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/browserAppleScript.ts，提交 bc925c3。
// 改动：Swift 源码移到 native/activity-browser-tab；浏览器脚本先检查无痕窗口；请求排队执行，停止时立即结束等待中的请求。

// Reading the frontmost browser's tab URL + title over AppleScript (macOS).

/** 最前面是无痕窗口时脚本只返回这个标记，不读网址和标题。 */
export const PRIVATE_WINDOW_MARK = 'private window';

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

// Browsers are addressed by bundle id, never by name: a name that does not
// resolve (a renamed or localized app) makes osascript open a "Where is …?"
// chooser, which turns it into a foreground app with a Dock icon under
// Alma's identity. An unknown id just fails with -1728 and shows nothing.
const CHROMIUM_SCRIPT = (bundleId: string): string => `
tell application id "${bundleId}"
    if it is running then
        try
            if mode of front window is "incognito" then return "${PRIVATE_WINDOW_MARK}"
        on error
            try
                if incognito of front window then return "${PRIVATE_WINDOW_MARK}"
            end try
        end try
        try
            set activeTab to active tab of front window
            set tabUrl to URL of activeTab
            set tabTitle to title of activeTab
            return tabUrl & (character id 9) & tabTitle
        on error
            return ""
        end try
    end if
end tell
return ""
`;

const SAFARI_SCRIPT = (bundleId: string): string => `
tell application id "${bundleId}"
    if it is running then
        try
            set currentTab to current tab of front window
            set tabUrl to URL of currentTab
            set tabTitle to name of currentTab
            return tabUrl & (character id 9) & tabTitle
        on error
            return ""
        end try
    end if
end tell
return ""
`;

const CHROMIUM_BUNDLE_IDS = new Set([
    'com.google.Chrome',
    'com.google.Chrome.canary',
    'com.google.Chrome.beta',
    'com.google.Chrome.dev',
    'org.chromium.Chromium',
    'com.microsoft.edgemac',
    'com.microsoft.edgemac.Beta',
    'com.microsoft.edgemac.Dev',
    'com.microsoft.edgemac.Canary',
    'com.brave.Browser',
    'com.brave.Browser.beta',
    'com.brave.Browser.nightly',
    'company.thebrowser.Browser',
    'company.thebrowser.dia',
    'com.vivaldi.Vivaldi',
    'com.vivaldi.Vivaldi.snapshot',
    'com.operasoftware.Opera',
    'com.operasoftware.OperaGX',
    'com.openai.atlas',
    'ai.perplexity.comet',
]);

const SAFARI_BUNDLE_IDS = new Set(['com.apple.Safari', 'com.apple.SafariTechnologyPreview']);

/** Browsers whose current tab URL + title AppleScript can read. */
export const SCRIPTABLE_BROWSER_BUNDLE_IDS: ReadonlySet<string> = new Set([...CHROMIUM_BUNDLE_IDS, ...SAFARI_BUNDLE_IDS]);

/**
 * Map a frontmost bundle id to the AppleScript that reads its current tab
 * URL + title. Returns null for non-browser apps (or browsers we don't yet
 * script — feel free to extend).
 */
export function getBrowserAppleScript(bundleId: string): string | null {
    if (CHROMIUM_BUNDLE_IDS.has(bundleId)) return CHROMIUM_SCRIPT(bundleId);
    if (SAFARI_BUNDLE_IDS.has(bundleId)) return SAFARI_SCRIPT(bundleId);
    return null;
}

/** Safari 不提供窗口是否为无痕浏览的接口，只有 Chromium 系浏览器能判断。 */
export function reportsPrivateWindows(bundleId: string): boolean {
    return CHROMIUM_BUNDLE_IDS.has(bundleId);
}

/**
 * How long one browser poll may run. Long enough for the user to answer the
 * Automation consent prompt ("Alma wants to control …"): killing osascript
 * while that prompt is up takes the prompt down with it, and the next poll
 * would raise it again — a Dock icon flashing every interval.
 */
export const BROWSER_POLL_TIMEOUT_MS = 60_000;

export class AppleScriptTimeoutError extends Error {}

/**
 * Environment for helpers spawned from Alma. LaunchServices registers an
 * unbundled executable under `__CFBundleIdentifier` when it has one, and Alma
 * passes its own id down — so every osascript would check in as Alma.
 */
export function helperEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.__CFBundleIdentifier;
    return env;
}

/**
 * How long Alma waits for one Accessibility read of the front window. The
 * helper gives a read 1.5s in all (0.5s a call), so a read still unanswered
 * at 3s means the helper itself is stuck.
 */
export const FRONT_WINDOW_TIMEOUT_MS = 3_000;

export interface FrontWindow {
    windowTitle: string;
    /** The app opens https links. */
    browser: boolean;
    /** The http(s) page a browser shows, '' when it could not be read. */
    url: string;
    /** That page's title, '' when unknown. */
    title: string;
}

/** The helper's `ax:` reply, or null when it is about another app (focus moved) or unreadable. */
export function parseFrontWindow(out: string, bundleId: string): FrontWindow | null {
    let raw: Record<string, unknown>;
    try {
        raw = JSON.parse(out);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object' || raw.bundleId !== bundleId) return null;
    const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const url = str(raw.url);
    return {
        windowTitle: str(raw.windowTitle),
        browser: raw.browser === true,
        url: /^https?:\/\//i.test(url) ? url : '',
        title: str(raw.title),
    };
}

interface PendingScript {
    resolve: (out: string) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}

/** Drives the compiled native/activity-browser-tab binary, one request at a time; later requests wait. */
export class AppleScriptHelper {
    private proc: ChildProcessWithoutNullStreams | null = null;
    private buffer = '';
    private pending: PendingScript | null = null;
    private tail: Promise<unknown> = Promise.resolve();
    private generation = 0;

    constructor(private readonly binaryPath: string) {}

    run(script: string, timeoutMs: number): Promise<string> {
        return this.send(Buffer.from(script, 'utf-8').toString('base64'), timeoutMs);
    }

    /** The front window over Accessibility, when `bundleId` is still the frontmost app. */
    async frontWindow(bundleId: string, timeoutMs: number): Promise<FrontWindow | null> {
        return parseFrontWindow(await this.send(`ax:${bundleId}`, timeoutMs), bundleId);
    }

    // 截图前的无痕检查和定时读取会同时发生。忙时直接报错会让无痕检查失效，所以排队。
    private send(line: string, timeoutMs: number): Promise<string> {
        const generation = this.generation;
        const next = this.tail.then(() => {
            if (generation !== this.generation) throw new Error('AppleScript helper stopped');
            return this.request(line, timeoutMs);
        });
        this.tail = next.catch(() => undefined);
        return next;
    }

    private request(line: string, timeoutMs: number): Promise<string> {
        const proc = this.ensureProcess();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                // Stuck on UI (a consent prompt): the process is unusable
                // until it returns, so drop it and start fresh next time.
                this.settle(new AppleScriptTimeoutError(`AppleScript timed out after ${timeoutMs}ms`));
                this.kill();
            }, timeoutMs);
            this.pending = { resolve, reject, timer };
            proc.stdin.write(`${line}\n`);
        });
    }

    /** Ends the helper; the running request and every waiting one are rejected. The next request starts it again. */
    stop(): void {
        this.generation++;
        this.settle(new Error('AppleScript helper stopped'));
        this.kill();
    }

    private kill(): void {
        const proc = this.proc;
        this.proc = null;
        this.buffer = '';
        if (!proc) return;
        try {
            proc.kill('SIGKILL');
        } catch {
            /* already exited */
        }
    }

    private ensureProcess(): ChildProcessWithoutNullStreams {
        if (this.proc) return this.proc;
        const proc = spawn(this.binaryPath, [], { env: helperEnv() });
        proc.stdout.on('data', (chunk: Buffer) => {
            if (this.proc !== proc) return;
            this.buffer += chunk.toString('utf-8');
            const lines = this.buffer.split('\n');
            this.buffer = lines.pop() ?? '';
            for (const line of lines) this.handleLine(line);
        });
        proc.stderr.on('data', (chunk: Buffer) => {
            const msg = chunk.toString('utf-8').trim();
            if (msg) console.error('[AppleScriptHelper] stderr:', msg);
        });
        proc.stdin.on('error', () => {
            /* the helper died mid-write; its exit handler rejects the request */
        });
        proc.on('error', err => {
            if (this.proc === proc) this.proc = null;
            this.settle(err);
        });
        proc.on('exit', code => {
            if (this.proc !== proc) return;
            this.proc = null;
            this.settle(new Error(`AppleScript helper exited (${code})`));
        });
        this.proc = proc;
        return proc;
    }

    private handleLine(line: string): void {
        const trimmed = line.trim();
        if (!trimmed) return;
        let reply: { ok?: boolean; out?: string; code?: number; error?: string };
        try {
            reply = JSON.parse(trimmed);
        } catch {
            return; // not a reply line
        }
        if (reply.ok) this.settle(null, (reply.out ?? '').trim());
        else this.settle(new Error(`${reply.error ?? 'AppleScript error'} (${reply.code ?? 0})`));
    }

    private settle(err: Error | null, out = ''): void {
        const pending = this.pending;
        if (!pending) return;
        this.pending = null;
        clearTimeout(pending.timer);
        if (err) pending.reject(err);
        else pending.resolve(out);
    }
}

export function runAppleScript(script: string, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn('/usr/bin/osascript', ['-e', script], { env: helperEnv() });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const killer = setTimeout(() => {
            timedOut = true;
            try {
                child.kill('SIGKILL');
            } catch {
                /* already exited */
            }
        }, timeoutMs);
        child.stdout.on('data', (c: Buffer) => {
            stdout += c.toString();
        });
        child.stderr.on('data', (c: Buffer) => {
            stderr += c.toString();
        });
        child.on('error', err => {
            clearTimeout(killer);
            reject(err);
        });
        child.on('close', code => {
            clearTimeout(killer);
            if (timedOut) reject(new AppleScriptTimeoutError(`osascript timed out after ${timeoutMs}ms`));
            else if (code === 0) resolve(stdout.trim());
            else reject(new Error(stderr.trim() || `osascript exited ${code}`));
        });
    });
}
