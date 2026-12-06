import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Image as ImageIcon } from 'lucide-react';
import { LATENT_COLOR_PRESETS, normalizeHexColor } from '../../../utils/latentColor';

// src/components/player/panel/LatentColorPicker.tsx
// The Latent background's colour swatches: follow the cover (default), one-tap presets, a hex
// field that takes a pasted code such as "#F26419", and the system colour picker. Shown under the
// background picker only while Latent is the active background.

export type LatentColorPickerProps = {
  /** `#RRGGBB`, or null while following the cover. */
  value: string | null;
  onChange: (color: string | null) => void;
  /** Smaller spacing for the narrow tuning sidebar. */
  compact?: boolean;
};

export default function LatentColorPicker({ value, onChange, compact = false }: LatentColorPickerProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const hintId = useId();
  const [draft, setDraft] = useState(value ?? '');
  const [invalid, setInvalid] = useState(false);

  // An outside change (a swatch, the picker, a reset) replaces whatever was being typed.
  useEffect(() => {
    setDraft(value ?? '');
    setInvalid(false);
  }, [value]);

  // Applied as soon as it reads as a colour, so a paste shows on the stage immediately; a half-typed
  // code waits silently and is only called out when the field is left.
  const applyDraft = (next: string) => {
    setDraft(next);
    const color = normalizeHexColor(next);
    if (color) {
      setInvalid(false);
      onChange(color);
    }
  };

  const commitDraft = () => {
    if (!draft.trim()) {
      setInvalid(false);
      setDraft(value ?? '');
      return;
    }
    const color = normalizeHexColor(draft);
    setInvalid(!color);
    if (color) {
      setDraft(color);
      onChange(color);
    }
  };

  const swatchSize = compact ? 'h-6 w-6' : 'h-7 w-7';

  return (
    <div className={`rounded-xl border border-white/10 bg-white/[0.03] ${compact ? 'p-2' : 'p-3'} space-y-2`}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-xs font-semibold text-slate-200">{t('panel.latentColor')}</label>
        <span className="font-mono text-[10px] text-slate-400">{value ?? t('panel.latentColorAuto')}</span>
      </div>
      <p id={hintId} className="text-[10px] leading-4 text-slate-400">{t('panel.latentColorHint')}</p>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('panel.latentColor')}>
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-pressed={value === null}
          title={t('panel.latentColorAutoHint')}
          aria-label={t('panel.latentColorAuto')}
          className={`flex ${swatchSize} items-center justify-center rounded-full border bg-gradient-to-br from-slate-500 via-slate-700 to-slate-900 text-white transition ${
            value === null ? 'border-[#62f5c4] ring-2 ring-[#62f5c4]/60' : 'border-white/20 hover:border-white/50'
          }`}
        >
          <ImageIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
        {LATENT_COLOR_PRESETS.map(color => {
          const selected = value === color;
          return (
            <button
              key={color}
              type="button"
              onClick={() => onChange(color)}
              aria-pressed={selected}
              aria-label={t('panel.latentColorSwatch', { color })}
              title={color}
              className={`flex ${swatchSize} items-center justify-center rounded-full border transition ${
                selected ? 'border-white ring-2 ring-white/70' : 'border-white/15 hover:border-white/50'
              }`}
              style={{ backgroundColor: color }}
            >
              {selected && <Check aria-hidden="true" className="h-3.5 w-3.5 text-white drop-shadow" />}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2">
        <input
          id={inputId}
          type="text"
          inputMode="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={12}
          placeholder="#F26419"
          value={draft}
          onChange={event => applyDraft(event.target.value)}
          onBlur={commitDraft}
          onKeyDown={event => { if (event.key === 'Enter') commitDraft(); }}
          aria-label={t('panel.latentColorInput')}
          aria-describedby={hintId}
          aria-invalid={invalid}
          className={`min-w-0 flex-1 rounded-lg border bg-black/30 px-2 py-1.5 font-mono text-xs uppercase text-white outline-none placeholder:normal-case placeholder:text-slate-500 focus:border-[#62f5c4] ${
            invalid ? 'border-rose-400' : 'border-white/10'
          }`}
        />
        <input
          type="color"
          value={value ?? '#F26419'}
          onChange={event => onChange(normalizeHexColor(event.target.value))}
          aria-label={t('panel.latentColorPicker')}
          title={t('panel.latentColorPicker')}
          className="h-8 w-9 shrink-0 cursor-pointer rounded-lg border border-white/10 bg-transparent p-0.5"
        />
      </div>
      {invalid && <p role="alert" className="text-[10px] leading-4 text-rose-300">{t('panel.latentColorInvalid')}</p>}
    </div>
  );
}
