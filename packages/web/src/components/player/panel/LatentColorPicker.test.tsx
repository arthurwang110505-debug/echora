// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n/testSetup';
import LatentColorPicker from './LatentColorPicker';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const render = async (value: string | null, onChange: (color: string | null) => void) => {
  await act(async () => {
    root!.render(<LatentColorPicker value={value} onChange={onChange} />);
  });
};

const textInput = () => host!.querySelector<HTMLInputElement>('input[type="text"]')!;

/** React tracks the value it last set, so a plain assignment would not fire onChange. */
const typeInto = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
  host = null;
});

describe('LatentColorPicker', () => {
  it('applies a pasted colour code straight away', async () => {
    const onChange = vi.fn();
    await render(null, onChange);

    await typeInto(textInput(), '#F26419');

    expect(onChange).toHaveBeenCalledWith('#F26419');
  });

  it('waits on a half-typed code and only flags it once the field is left', async () => {
    const onChange = vi.fn();
    await render('#3A86FF', onChange);

    await typeInto(textInput(), '#F26');
    expect(onChange).toHaveBeenCalledWith('#FF2266');
    onChange.mockClear();

    await typeInto(textInput(), '#F264');
    expect(onChange).not.toHaveBeenCalled();
    expect(host!.querySelector('[role="alert"]')).toBeNull();

    await act(async () => { textInput().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(host!.querySelector('[role="alert"]')).not.toBeNull();
    expect(textInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('picks a swatch, and returns to the cover colours', async () => {
    const onChange = vi.fn();
    await render('#F26419', onChange);

    const pressed = host!.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    expect(pressed.title).toBe('#F26419');

    const blue = host!.querySelector<HTMLButtonElement>('button[title="#3A86FF"]')!;
    await act(async () => { blue.click(); });
    expect(onChange).toHaveBeenLastCalledWith('#3A86FF');

    const auto = host!.querySelector<HTMLButtonElement>('button[aria-pressed="false"] svg')!.closest('button')!;
    await act(async () => { auto.click(); });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
