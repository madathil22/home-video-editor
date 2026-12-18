import { useEffect, useState } from "react";
import { useEditor } from "@/state/projectStore";
import { SLIDE_PRESETS, type SlidePlacement } from "@/lib/visual";
import {
  DEFAULT_SLIDE_DURATION,
  SLIDE_THEMES,
  SLIDE_THEME_LIST,
  type SlideTheme,
} from "@/types/project";
import { SlideIcon, SparklesIcon, XIcon } from "./Icons";

export default function SlideModal({ onClose }: { onClose: () => void }) {
  const addSlide = useEditor((s) => s.addSlide);
  const showToast = useEditor((s) => s.showToast);

  const [activePresetId, setActivePresetId] = useState<string>("intro");
  const [title, setTitle] = useState(SLIDE_PRESETS[0].config.title);
  const [subtitle, setSubtitle] = useState(SLIDE_PRESETS[0].config.subtitle);
  const [theme, setTheme] = useState<SlideTheme>(SLIDE_PRESETS[0].config.theme);
  const [duration, setDuration] = useState(DEFAULT_SLIDE_DURATION);
  const [fadeIn, setFadeIn] = useState(SLIDE_PRESETS[0].config.fadeIn);
  const [fadeOut, setFadeOut] = useState(SLIDE_PRESETS[0].config.fadeOut);
  const [placement, setPlacement] = useState<SlidePlacement>(SLIDE_PRESETS[0].placement);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const applyPreset = (presetId: string) => {
    const preset = SLIDE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(preset.id);
    setTitle(preset.config.title);
    setSubtitle(preset.config.subtitle);
    setTheme(preset.config.theme);
    setDuration(preset.duration);
    setFadeIn(preset.config.fadeIn);
    setFadeOut(preset.config.fadeOut);
    setPlacement(preset.placement);
  };

  const themeStyle = SLIDE_THEMES[theme];
  const canSubmit = title.trim().length > 0 || subtitle.trim().length > 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    addSlide(
      {
        title: title.trim(),
        subtitle: subtitle.trim(),
        theme,
        fadeIn,
        fadeOut,
      },
      duration,
      placement
    );
    showToast("info", `Added slide "${title.trim() || subtitle.trim()}".`);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm grid place-items-center p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="slide-modal-title"
        onSubmit={submit}
        className="w-[560px] max-h-full overflow-y-auto bg-panel/95 backdrop-blur-xl border border-edge
                   rounded-2xl shadow-[0_25px_70px_-15px_rgba(0,0,0,0.95)]
                   animate-fade-in-up"
      >
        <div className="h-[2px] w-full bg-cyan-500/70" />

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-edge">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-cyan-700/35 border border-cyan-400/40
                            grid place-items-center text-cyan-200">
              <SlideIcon className="w-4 h-4" />
            </div>
            <div>
              <h2 id="slide-modal-title" className="text-sm font-semibold text-white leading-tight">
                Add Slide
              </h2>
              <p className="text-[11px] text-slate-400">
                Title screen, chapter divider, or ending credits
              </p>
            </div>
          </div>
          <button
            type="button"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
            onClick={onClose}
            title="Close (Esc)"
            aria-label="Close slide dialog"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {/* Quick presets */}
          <div>
            <div className="label">Quick preset</div>
            <div className="grid grid-cols-3 gap-2">
              {SLIDE_PRESETS.map((preset) => {
                const active = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset.id)}
                    className={`text-left p-2.5 rounded-xl border transition-colors duration-150 ${
                      active
                        ? "border-cyan-400 bg-cyan-500/15 text-white"
                        : "border-edge bg-panelAlt/60 hover:border-slate-500 text-slate-300"
                    }`}
                  >
                    <div className="text-xs font-semibold leading-tight">{preset.label}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">
                      {preset.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live mini-preview */}
          <div
            className="relative aspect-video w-full rounded-xl overflow-hidden border border-white/10
                       flex flex-col items-center justify-center text-center px-8 select-none shadow-inner"
            style={{ background: themeStyle.gradientCss }}
          >
            {title.trim() && (
              <div
                className="text-xl font-bold tracking-tight whitespace-pre-line leading-tight"
                style={{ color: themeStyle.titleHex }}
              >
                {title}
              </div>
            )}
            <div
              className="w-12 h-[3px] rounded-full my-2.5 opacity-85"
              style={{ backgroundColor: themeStyle.accentHex }}
            />
            {subtitle.trim() && (
              <div
                className="text-xs font-medium whitespace-pre-line leading-relaxed opacity-90"
                style={{ color: themeStyle.subtitleHex }}
              >
                {subtitle}
              </div>
            )}
          </div>

          {/* Text inputs */}
          <div className="space-y-2.5">
            <label className="block">
              <span className="label">Title</span>
              <input
                type="text"
                className="field text-xs"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Day 2 — Yellowstone"
                autoFocus
              />
            </label>
            <label className="block">
              <span className="label">Subtitle</span>
              <textarea
                rows={2}
                className="field text-xs resize-none"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="Optional subtitle or credits lines…"
              />
            </label>
          </div>

          {/* Theme selector */}
          <div>
            <div className="label">Background style</div>
            <div className="grid grid-cols-4 gap-2">
              {SLIDE_THEME_LIST.map((t) => {
                const active = theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-xs font-medium transition-all ${
                      active
                        ? "border-cyan-400 bg-cyan-500/10 text-white shadow-neon-cyan"
                        : "border-edge bg-panelAlt/60 text-slate-300 hover:border-slate-600"
                    }`}
                  >
                    <span
                      className="w-4 h-4 rounded-md shrink-0 ring-1 ring-white/20"
                      style={{ background: t.gradientCss }}
                    />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Timing & placement */}
          <div className="grid grid-cols-3 gap-2.5">
            <label className="block">
              <span className="label">Duration (s)</span>
              <input
                type="number"
                className="field text-xs font-mono tabular-nums"
                min={0.5}
                max={60}
                step={0.5}
                value={duration}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDuration(v);
                }}
              />
            </label>
            <label className="block">
              <span className="label">Fade in (s)</span>
              <input
                type="number"
                className="field text-xs font-mono tabular-nums"
                min={0}
                max={5}
                step={0.1}
                value={fadeIn}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setFadeIn(Math.max(0, v));
                }}
              />
            </label>
            <label className="block">
              <span className="label">Fade out (s)</span>
              <input
                type="number"
                className="field text-xs font-mono tabular-nums"
                min={0}
                max={5}
                step={0.1}
                value={fadeOut}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setFadeOut(Math.max(0, v));
                }}
              />
            </label>
          </div>

          <div>
            <div className="label">Insert position</div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "start", label: "At start (Intro)" },
                  { id: "playhead", label: "At playhead" },
                  { id: "end", label: "At end (Outro)" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPlacement(opt.id)}
                  className={`py-1.5 px-2.5 rounded-lg border text-xs font-medium transition-all ${
                    placement === opt.id
                      ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
                      : "border-edge bg-panelAlt/60 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-edge bg-panelAlt/40">
          <button type="button" className="btn-ghost text-xs" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary text-xs" disabled={!canSubmit}>
            <SparklesIcon className="w-3.5 h-3.5" />
            <span>Insert slide</span>
          </button>
        </div>
      </form>
    </div>
  );
}
