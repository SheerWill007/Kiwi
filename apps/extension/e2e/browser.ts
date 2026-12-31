import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

// Drives the installed Chrome through its DevTools protocol. A testing library would do this too, but the ones
// we looked at depend on a package that our supply-chain rules refuse.

const CHROME = [
  process.env['CHROME_PATH'],
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((path) => path !== undefined && existsSync(path));

/** Opening a vault takes seconds on a slow computer, on purpose. */
const TIMEOUT = 30_000;
/** Sometimes Chrome loses a question about a page that is just appearing. Then the next one gets the answer. */
const ONE_LOOK = 10_000;

type Params = Record<string, unknown>;
interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Params;
  readonly result?: unknown;
  readonly error?: { readonly message: string };
  readonly sessionId?: string;
}

/** Repeats `look` until it returns something. */
async function waitFor<T>(
  what: string,
  look: () => Promise<T | undefined>,
  patience = TIMEOUT,
): Promise<T> {
  const end = Date.now() + patience;
  for (;;) {
    const looking = look();
    // Nobody listens any more if this one took too long.
    looking.catch(() => undefined);
    const found = await Promise.race([looking, pause(ONE_LOOK)]);
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`Waited in vain for ${what}`);
    await pause(50);
  }
}

const pause = (milliseconds: number): Promise<undefined> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds, undefined);
  });

interface Waiting {
  readonly sessionId: string | undefined;
  readonly settle: (message: Pick<Message, 'result' | 'error'>) => void;
}

export class Browser {
  readonly #process: ChildProcess;
  readonly #input: Writable;
  readonly #waiting = new Map<number, Waiting>();
  readonly #listeners = new Set<(message: Message) => void>();
  #nextId = 1;

  /** An empty folder for this run only: the profile, and downloads. */
  readonly folder = mkdtempSync(join(tmpdir(), 'kiwi-e2e-'));
  extensionId = '';

  private constructor(flags: readonly string[]) {
    if (CHROME === undefined) throw new Error('Chrome was not found. Set CHROME_PATH.');
    this.#process = spawn(
      CHROME,
      [
        '--headless=new',
        '--remote-debugging-pipe',
        '--enable-unsafe-extension-debugging',
        `--user-data-dir=${join(this.folder, 'profile')}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        ...flags,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
    );
    this.#input = this.#process.stdio[3] as Writable;
    let buffer = '';
    (this.#process.stdio[4] as Readable).on('data', (data: Buffer) => {
      buffer += data.toString();
      for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
        this.#receive(JSON.parse(buffer.slice(0, end)) as Message);
        buffer = buffer.slice(end + 1);
      }
    });
  }

  static async launch(extension: string, flags: readonly string[] = []): Promise<Browser> {
    const browser = new Browser(flags);
    const loaded = await browser.send<{ id: string }>('Extensions.loadUnpacked', {
      path: extension,
    });
    browser.extensionId = loaded.id;
    await browser.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: browser.folder,
    });
    return browser;
  }

  #receive(message: Message): void {
    if (message.id !== undefined) {
      this.#settle(message.id, message);
      return;
    }
    for (const listener of this.#listeners) listener(message);
    if (message.method !== 'Target.detachedFromTarget') return;
    // Chrome does not answer what somebody asked about a page that has closed since.
    for (const [id, { sessionId }] of this.#waiting) {
      if (sessionId !== undefined && sessionId === message.params?.['sessionId']) {
        this.#settle(id, { error: { message: 'The page is gone' } });
      }
    }
  }

  #settle(id: number, answer: Pick<Message, 'result' | 'error'>): void {
    this.#waiting.get(id)?.settle(answer);
    this.#waiting.delete(id);
  }

  send<T>(method: string, params: Params = {}, sessionId?: string): Promise<T> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${method}: Chrome did not answer`));
      }, TIMEOUT);
      const settle: Waiting['settle'] = ({ result, error }) => {
        clearTimeout(timer);
        if (error) reject(new Error(`${method}: ${error.message}`));
        else resolve(result as T);
      };
      this.#waiting.set(id, { sessionId, settle });
      this.#input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  onEvent(listener: (message: Message) => void): void {
    this.#listeners.add(listener);
  }

  /** Opens a page of the extension, such as `popup.html`. */
  open(path: string, size = { width: 1280, height: 800 }): Promise<Page> {
    return this.visit(`chrome-extension://${this.extensionId}/${path}`, size);
  }

  /** Opens any page. */
  async visit(url: string, size = { width: 1280, height: 800 }): Promise<Page> {
    // Chrome does not draw tabs in the background, so every page gets its own window.
    const { targetId } = await this.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      newWindow: true,
    });
    const page = await Page.attach(this, targetId, size);
    await page.send('Page.navigate', { url });
    return page;
  }

  async #targets(type: string, part: string): Promise<string[]> {
    const { targetInfos } = await this.send<{
      targetInfos: { targetId: string; type: string; url: string }[];
    }>('Target.getTargets');
    return targetInfos
      .filter((target) => target.type === type && target.url.includes(part))
      .map(({ targetId }) => targetId);
  }

  /** How many windows of the extension show this page. */
  async count(path: string): Promise<number> {
    return (await this.#targets('page', `${this.extensionId}/${path}`)).length;
  }

  /** Waits for a window that the extension opens by itself. */
  async window(path: string, patience?: number): Promise<Page> {
    const look = async () => {
      const [found] = await this.#targets('page', `${this.extensionId}/${path}`);
      return found;
    };
    const targetId = await waitFor(`the window ${path}`, look, patience);
    return Page.attach(this, targetId);
  }

  /** Stops the service worker, as Chrome does whenever it likes. */
  async stopServiceWorker(): Promise<void> {
    const [worker] = await this.#targets('service_worker', this.extensionId);
    if (worker !== undefined) await this.send('Target.closeTarget', { targetId: worker });
  }

  /** Closes Chrome the normal way, so that it writes everything it wants to keep. */
  async close(): Promise<void> {
    if (this.#process.exitCode !== null) return;
    const exited = new Promise((resolve) => this.#process.once('exit', resolve));
    await this.send('Browser.close').catch(() => undefined);
    await exited;
  }

  removeFolder(): void {
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

type Role =
  | 'alert'
  | 'button'
  | 'checkbox'
  | 'combobox'
  | 'heading'
  | 'link'
  | 'radio'
  | 'status'
  | 'textbox';

export class Page {
  /** Everything the page or the content security policy complained about. */
  readonly complaints: string[] = [];
  readonly #browser: Browser;
  readonly #targetId: string;
  readonly #sessionId: string;
  /** Where a script of the extension runs beside the page, once there is one. */
  #besideId: number | undefined;

  private constructor(browser: Browser, targetId: string, sessionId: string) {
    this.#browser = browser;
    this.#targetId = targetId;
    this.#sessionId = sessionId;
    browser.onEvent(({ method, params = {}, sessionId: from }) => {
      if (from !== sessionId) return;
      if (method === 'Runtime.exceptionThrown') this.complaints.push(JSON.stringify(params));
      const { context } = params as { context?: { id: number; origin: string } };
      if (context?.origin === `chrome-extension://${browser.extensionId}`) {
        this.#besideId = context.id;
      }
      const { entry } = params as { entry?: { level: string; text: string } };
      if (method === 'Log.entryAdded' && entry && entry.level !== 'verbose') {
        this.complaints.push(entry.text);
      }
      const { type, args } = params as { type?: string; args?: { value?: unknown }[] };
      if (method === 'Runtime.consoleAPICalled' && (type === 'error' || type === 'warning')) {
        this.complaints.push(JSON.stringify(args));
      }
    });
  }

  static async attach(
    browser: Browser,
    targetId: string,
    size?: { width: number; height: number },
  ): Promise<Page> {
    const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const page = new Page(browser, targetId, sessionId);
    for (const domain of ['Page', 'Runtime', 'Log', 'DOM', 'Accessibility']) {
      await page.send(`${domain}.enable`);
    }
    // Only one window has the focus, but a test looks at several at once.
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    if (size) {
      const view = { ...size, deviceScaleFactor: 2, mobile: false };
      await page.send('Emulation.setDeviceMetricsOverride', view);
    }
    return page;
  }

  send<T>(method: string, params: Params = {}): Promise<T> {
    return this.#browser.send<T>(method, params, this.#sessionId);
  }

  /** From a page of the extension: opens the popup over another page, as a click on the icon does there. */
  async openPopup(over: Page): Promise<Page> {
    const { windowId } = await over.send<{ windowId: number }>('Browser.getWindowForTarget');
    await this.evaluate(`chrome.windows
      .update(${String(windowId)}, { focused: true })
      .then(({ id }) => chrome.action.openPopup({ windowId: id }))`);
    return this.#browser.window('popup.html');
  }

  /** Runs code beside the page, with the rights that the extension's own script has there. */
  evaluateBeside<T>(expression: string): Promise<T> {
    if (this.#besideId === undefined) throw new Error('No script of the extension runs here.');
    return this.evaluate<T>(expression, { contextId: this.#besideId });
  }

  /** Runs code in the page and returns its result. */
  async evaluate<T>(expression: string, where: { contextId?: number } = {}): Promise<T> {
    const { result, exceptionDetails } = await this.send<{
      result: { value: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...where });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  }

  /** Finds an element the way a screen reader does. It has to be the only one with that role and name. */
  async #find(role: Role, name: string): Promise<number | undefined> {
    const { root } = await this.send<{ root: { nodeId: number } }>('DOM.getDocument');
    const { nodes } = await this.send<{
      nodes: { backendDOMNodeId: number; ignored: boolean }[];
    }>('Accessibility.queryAXTree', { nodeId: root.nodeId, role, accessibleName: name });
    const [found, other] = nodes.filter(({ ignored }) => !ignored);
    if (other) throw new Error(`There is more than one ${role} "${name}"`);
    return found?.backendDOMNodeId;
  }

  async #locate(role: Role, name: string): Promise<number> {
    try {
      return await waitFor(`${role} "${name}"`, () =>
        this.#find(role, name).catch(() => undefined),
      );
    } catch (error) {
      throw new Error(`${String(error)}. The page says: ${await this.text()}`, { cause: error });
    }
  }

  async see(role: Role, name: string): Promise<void> {
    await this.#locate(role, name);
  }

  async has(role: Role, name: string): Promise<boolean> {
    return (await this.#find(role, name)) !== undefined;
  }

  /** Clicks with the mouse, in the middle of the element. Like a person, it waits until the element stands still. */
  async click(role: Role, name: string): Promise<void> {
    await this.#locate(role, name);
    let before = '';
    const corners = await waitFor(`${role} "${name}" to stand still`, async () => {
      // Looked up again every time, because the page may have drawn it anew.
      const backendNodeId = await this.#find(role, name).catch(() => undefined);
      if (backendNodeId === undefined) return undefined;
      const box = await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId })
        .then(() =>
          this.send<{ model: { content: number[] } }>('DOM.getBoxModel', { backendNodeId }),
        )
        .catch(() => undefined);
      const now = box?.model.content ?? [];
      const isStill = now.length > 0 && now.join() === before;
      before = now.join();
      return isStill ? now : undefined;
    });
    const [x1 = 0, y1 = 0, , , x3 = 0, y3 = 0] = corners;
    const mouse = { x: (x1 + x3) / 2, y: (y1 + y3) / 2, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' });
    await this.send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' });
  }

  /** Replaces the text of a field. */
  async type(label: string, text: string): Promise<void> {
    const backendNodeId = await this.#locate('textbox', label);
    const { object } = await this.send<{ object: { objectId: string } }>('DOM.resolveNode', {
      backendNodeId,
    });
    await this.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: 'function () { this.focus(); this.select(); }',
    });
    await this.send('Input.insertText', { text });
  }

  async press(key: string, code: number): Promise<void> {
    const event = { key, windowsVirtualKeyCode: code, text: key === 'Enter' ? '\r' : undefined };
    await this.send('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
    await this.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  }

  async chooseFile(selector: string, path: string): Promise<void> {
    const { root } = await this.send<{ root: { nodeId: number } }>('DOM.getDocument');
    const { nodeId } = await this.send<{ nodeId: number }>('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    });
    await this.send('DOM.setFileInputFiles', { files: [path], nodeId });
  }

  text(): Promise<string> {
    return this.evaluate<string>('document.body.innerText');
  }

  async go(path: string): Promise<void> {
    await this.evaluate(`location.hash = ${JSON.stringify(`#${path}`)}`);
  }

  async screenshot(file: string): Promise<void> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(data, 'base64'));
  }

  async close(): Promise<void> {
    await this.#browser.send('Target.closeTarget', { targetId: this.#targetId });
  }
}

export { waitFor };
