import { vi } from 'vitest';
import { call } from './invoke';

/** What UI Kit sends to Jira for rendering. */
export interface Node {
  type: string;
  props: Record<string, any>;
  children: Node[];
}

let current: Page | undefined;

/** `@forge/bridge` keeps the first bridge it sees, so one stable object forwards to the open page. */
const bridge = {
  callBridge: async (command: string, data: any): Promise<unknown> => current?.answer(command, data),
};

export class Page {
  live: Node = { type: 'Root', props: {}, children: [] };
  rovoCalls: any[] = [];
  invocations: string[] = [];
  private pending = 0;

  private constructor(readonly accountId: string, readonly rovoEnabled: boolean) {}

  /** Loads the real page bundle entry with a bridge that calls the real resolver. */
  static async open(accountId: string, { rovoEnabled = true } = {}): Promise<Page> {
    const page = new Page(accountId, rovoEnabled);
    current = page;
    vi.resetModules();
    Object.assign(globalThis, { self: globalThis, __bridge: bridge });
    // @ts-expect-error The page is plain JSX and has no type declarations.
    await import('../../src/frontend/index.jsx');
    await page.settle();
    return page;
  }

  async answer(command: string, data: any): Promise<unknown> {
    if (command === 'reconcile') {
      // Elements passed as props carry React internals and fail here, as they might on the real bridge.
      JSON.stringify(data.forgeDoc);
      this.live = data.forgeDoc;
      return undefined;
    }
    if (command === 'invoke') {
      this.invocations.push(data.functionKey);
      this.pending += 1;
      return call(this.accountId, data.functionKey, data.payload).finally(() => {
        this.pending -= 1;
      });
    }
    if (command === 'isRovoEnabled') return this.rovoEnabled;
    if (command === 'openRovo') return this.rovoCalls.push(data) > 0;
    throw new Error(`Unexpected bridge command ${command}`);
  }

  async settle(): Promise<void> {
    for (let quiet = 0; quiet < 8; quiet += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      if (this.pending > 0) quiet = 0;
    }
  }

  all(type: string, from: Node = this.live): Node[] {
    return [...(from.type === type ? [from] : []), ...from.children.flatMap((child) => this.all(type, child))];
  }

  text(from: Node = this.live): string {
    if (from.type === 'String') return String(from.props.text);
    const own = ['title', 'header', 'description', 'text'].flatMap((key) => (typeof from.props[key] === 'string' ? [from.props[key]] : []));
    return [...own, ...from.children.map((child) => this.text(child))].join(' ').replace(/\s+/g, ' ').trim();
  }

  button(label: string, from?: Node): Node {
    const matches = this.all('Button', from).filter((node) => this.text(node) === label);
    if (matches.length === 0) throw new Error(`No button "${label}". Found: ${this.all('Button', from).map((node) => this.text(node)).join(' | ')}`);
    return matches[0] as Node;
  }

  async click(label: string, from?: Node): Promise<void> {
    const button = this.button(label, from);
    if (button.props.isDisabled) throw new Error(`Button "${label}" is disabled`);
    button.props.onClick({});
    await this.settle();
  }

  async type(id: string, value: string): Promise<void> {
    const field = this.all('Textfield').find((node) => node.props.id?.endsWith(`-${id}`));
    if (!field) throw new Error(`No text field ${id}`);
    field.props.onChange({ target: { value } });
    await this.settle();
  }

  /** What the user sees in a controlled text field. */
  fieldValue(id: string): string {
    return this.all('Textfield').find((node) => node.props.id?.endsWith(`-${id}`))?.props.value;
  }

  async choose(inputId: string, value: unknown): Promise<void> {
    const select = this.all('Select').find((node) => node.props.inputId?.endsWith(`-${inputId}`));
    if (!select) throw new Error(`No select ${inputId}`);
    select.props.onChange(value);
    await this.settle();
  }

  table(label: string): Record<string, string>[] {
    const table = this.all('DynamicTable').find((node) => node.props.label === label);
    if (!table) throw new Error(`No table ${label}`);
    return this.all('Row', table).map((row) =>
      Object.fromEntries(row.children.map((cell) => [cell.props.cellKey, this.text(cell)])),
    );
  }

  row(tableLabel: string, name: string): Node {
    const table = this.all('DynamicTable').find((node) => node.props.label === tableLabel) as Node;
    const row = this.all('Row', table).find((candidate) => this.text(candidate).startsWith(name));
    if (!row) throw new Error(`No row ${name}`);
    return row;
  }

  verdicts(): string[] {
    return this.table('Effect of the change on each test').map((row) => row.verdict as string);
  }
}
