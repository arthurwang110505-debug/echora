// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LrcLibTrack } from '@echora/core';
import i18n from '../../../i18n';
import LrcLibSearchPanel, { type LrcLibSearchPanelProps } from './LrcLibSearchPanel';

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const track = (overrides: Partial<LrcLibTrack>): LrcLibTrack => ({
  id: 1,
  name: '晴天',
  artistName: '周杰倫',
  albumName: '葉惠美',
  duration: 269,
  instrumental: false,
  syncedLyrics: '[00:29.00] 故事的小黃花',
  ...overrides,
});

const render = async (props: Partial<LrcLibSearchPanelProps> = {}) => {
  const merged: LrcLibSearchPanelProps = {
    songTitle: '晴天',
    songArtist: '周杰倫',
    songDuration: 269,
    onSearch: vi.fn(async () => []),
    onApply: vi.fn(() => true),
    ...props,
  };
  host = document.createElement('div');
  document.body.append(host);
  await act(async () => {
    root = createRoot(host as HTMLDivElement);
    root.render(<LrcLibSearchPanel {...merged} />);
  });
  return merged;
};

const input = () => host!.querySelector('input[type="search"]') as HTMLInputElement;

const typeInto = async (element: HTMLInputElement, value: string) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const submit = async () => {
  await act(async () => {
    host!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
};

const applyButtons = () => Array.from(host!.querySelectorAll('li button')) as HTMLButtonElement[];
const resultTitles = () => Array.from(host!.querySelectorAll('li')).map(item => item.querySelector('p')?.textContent ?? '');

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
  host = null;
});

describe('LrcLibSearchPanel', () => {
  it('opens on the cleaned title and artist of the playing song', async () => {
    await render({ songTitle: 'Bohemian Rhapsody - Remastered 2011', songArtist: 'Queen' });
    expect(input().value).toBe('Bohemian Rhapsody Queen');
  });

  it('searches with what the listener typed', async () => {
    const props = await render();
    await typeInto(input(), 'Sunny Day Jay Chou');
    await submit();
    expect(props.onSearch).toHaveBeenCalledWith('Sunny Day Jay Chou', expect.any(AbortSignal));
  });

  it('puts the record that fits the playing song first and marks it', async () => {
    await render({
      onSearch: vi.fn(async () => [
        track({ id: 1, name: '晴天 (Cover)', artistName: 'Piano Channel', duration: 200 }),
        track({ id: 2 }),
      ]),
    });
    await submit();

    expect(resultTitles()[0]).toContain('晴天');
    expect(resultTitles()[0]).toContain(t('panel.lrclibBestMatch'));
    expect(resultTitles()[1]).toContain('晴天 (Cover)');
  });

  it('applies the chosen record and confirms it', async () => {
    const chosen = track({ id: 2 });
    const props = await render({ onSearch: vi.fn(async () => [chosen]) });
    await submit();

    await act(async () => { applyButtons()[0]!.click(); });

    expect(props.onApply).toHaveBeenCalledWith(chosen);
    expect(applyButtons()[0]!.textContent).toContain(t('panel.lrclibApplied'));
  });

  it('lists records without timed lyrics last and does not let them be applied', async () => {
    await render({
      onSearch: vi.fn(async () => [
        track({ id: 1, syncedLyrics: undefined, plainLyrics: '故事的小黃花' }),
        track({ id: 2, name: '晴天', artistName: 'Someone Else', duration: 180 }),
      ]),
    });
    await submit();

    const buttons = applyButtons();
    expect(buttons[0]!.disabled).toBe(false);
    expect(buttons[1]!.disabled).toBe(true);
    expect(host!.textContent).toContain(t('panel.lrclibPlainOnly'));
  });

  it('says so when nothing was found', async () => {
    await render({ onSearch: vi.fn(async () => []) });
    await submit();
    expect(host!.textContent).toContain(t('panel.lrclibNoResults'));
  });

  it('tells a failed search apart from an empty one', async () => {
    await render({ onSearch: vi.fn(async () => { throw new Error('offline'); }) });
    await submit();
    expect(host!.textContent).toContain(t('panel.lrclibSearchFailed'));
  });

  it('reports a record that could not be applied', async () => {
    await render({ onSearch: vi.fn(async () => [track({})]), onApply: vi.fn(() => false) });
    await submit();
    await act(async () => { applyButtons()[0]!.click(); });
    expect(host!.textContent).toContain(t('panel.lrclibApplyFailed'));
  });
});
