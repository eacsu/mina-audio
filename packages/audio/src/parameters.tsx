import { useId, useState, useEffect, useRef, useCallback } from "react";
import { Button, Checkbox, Input, RangeSlider, Select, type RangeValue } from "@eacsu/mina-ui";
import { RotateCcw } from "lucide-react";
import type { Backend } from "./wasm.js";
import type { WindowName, Scale } from "./format.js";
import { SpectrumRamp } from "./scope.js";
import { spectrumPalettes as palettes } from "./palettes.js";

export function ParameterNumber({
  label,
  value,
  min,
  max,
  onCommit,
  presets,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (n: number) => void;
  presets?: number[];
}) {
  const list = useId();
  const [draft, edit] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const editing = draft !== undefined;
  // Dialog listens on document capture. Cancel a pending edit before it dismisses the panel.
  useEffect(() => {
    if (!editing) return;
    function undo(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.target !== input.current || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      edit(undefined);
    }
    window.addEventListener("keydown", undo, true);
    return () => window.removeEventListener("keydown", undo, true);
  }, [editing]);
  return (
    <>
      <Input
        variant="underline"
        ref={input}
        type="number"
        className="ma-number"
        aria-label={label}
        min={min}
        max={max}
        step={1}
        list={presets ? list : undefined}
        value={draft ?? value}
        onChange={(e) => edit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const n = e.currentTarget.valueAsNumber;
          if (e.currentTarget.validity.valid && Number.isFinite(n) && n !== value) onCommit(n);
          edit(undefined);
        }}
      />
      {presets && (
        <datalist id={list}>
          {presets.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      )}
    </>
  );
}

function Band({
  label,
  unit,
  value,
  min,
  max,
  change,
}: {
  label: string;
  unit: string;
  value: RangeValue;
  min: number;
  max: number;
  change: (v: RangeValue) => void;
}) {
  return (
    <div className="ma-band">
      <div className="ma-band-row">
        <span>{label}</span>
        <ParameterNumber
          label={label + "下限"}
          min={min}
          max={value[1] - 1}
          value={value[0]}
          onCommit={(n) => change([n, value[1]])}
        />
        <span>–</span>
        <ParameterNumber
          label={label + "上限"}
          min={value[0] + 1}
          max={max}
          value={value[1]}
          onCommit={(n) => change([value[0], n])}
        />
        {unit}
      </div>
      <RangeSlider
        label={label}
        min={min}
        max={max}
        step={1}
        value={value}
        onValueChange={(v) => {
          if (v[0] < v[1]) change(v);
        }}
      />
    </div>
  );
}
const defaults = {
  fftSize: 1024,
  window: "hann" as WindowName,
  hopMs: 20,
  preEmphasis: 0,
  backend: "auto" as Backend,
};
const options = (choices: (string | number)[]) =>
  choices.map((v) => ({ label: String(v), value: String(v) }));
const pairs = (names: Record<string, string>) =>
  Object.entries(names).map(([value, label]) => ({ value, label }));
export function useAnalysisParameters() {
  const [settings, configure] = useState(defaults);
  const [scale, setScale] = useState<Scale>("speech");
  const [palette, color] = useState("苍渊·白垣");
  const [db, setDB] = useState<RangeValue>([-88, 0]);
  const [showLegend, toggleLegend] = useState(false);
  const [hz, setHz] = useState<RangeValue>();
  function panel(limit: number, initialMax = limit) {
    const defaultUpperHz = Math.min(limit, initialMax);
    const band: RangeValue = hz && hz[1] <= limit ? hz : [0, defaultUpperHz];
    const change = (values: Partial<typeof defaults>) => configure({ ...settings, ...values });
    const fields = (
      <div className="ma-parameters">
        <h3>时频分析</h3>
        <div className="ma-param">
          <span>FFT 点数</span>
          <Select
            label="FFT 点数"
            options={options([256, 512, 1024, 2048, 4096, 8192, 16384])}
            value={String(settings.fftSize)}
            onValueChange={(v) => change({ fftSize: +v })}
          />
        </div>
        <div className="ma-param">
          <span>窗函数</span>
          <Select
            label="窗函数"
            options={pairs({
              hann: "Hann",
              hamming: "Hamming",
              blackman: "Blackman",
              rectangular: "矩形窗",
            })}
            value={settings.window}
            onValueChange={(v) => change({ window: v as WindowName })}
          />
        </div>
        <div className="ma-param">
          <span>帧移</span>
          <div className="ma-hop">
            <ParameterNumber
              label="帧移"
              value={settings.hopMs}
              presets={[5, 10, 20, 40, 80]}
              min={1}
              max={1000}
              onCommit={(hopMs) => change({ hopMs })}
            />{" "}
            ms
          </div>
        </div>
        <label>
          <Checkbox
            checked={!!settings.preEmphasis}
            onChange={(e) => change({ preEmphasis: e.target.checked ? 0.97 : 0 })}
          />
          预加重 · 0.97
        </label>
        <h3>显示</h3>
        <div className="ma-param">
          <span>频率轴</span>
          <Select
            label="频率轴"
            options={pairs({
              speech: "语音对数",
              linear: "线性",
              mel: "Mel",
              log: "对数",
              hybrid: "分段对数",
            })}
            value={scale}
            onValueChange={(v) => setScale(v as Scale)}
          />
        </div>
        <div className="ma-param">
          <span>色带</span>
          <Select
            label="色带"
            options={options(Object.keys(palettes))}
            value={palette}
            onValueChange={color}
          />
        </div>
        <SpectrumRamp palette={palettes[palette]} />
        <label>
          <Checkbox checked={showLegend} onChange={(e) => toggleLegend(e.currentTarget.checked)} /> 显示色标
        </label>
        <Band label="频率范围" unit="Hz" value={band} min={0} max={limit} change={setHz} />
        <Band label="动态范围" unit="dBFS" value={db} min={-120} max={0} change={setDB} />
        <div className="ma-param ma-engine">
          <span>计算后端</span>
          <Select
            label="计算后端"
            options={pairs({ auto: "自动", wasm: "Wasm SIMD", js: "JavaScript" })}
            value={settings.backend}
            onValueChange={(v) => change({ backend: v as Backend })}
          />
        </div>
        <Button
          variant="ghost"
          onClick={() => {
            configure(defaults);
            toggleLegend(false);
            setHz(undefined);
            setDB([-88, 0]);
            setScale("speech");
            color("苍渊·白垣");
          }}
        >
          <RotateCcw size={14} /> 恢复默认
        </Button>
      </div>
    );
    return {
      fields,
      display: {
        showLegend,
        scale,
        minDB: db[0],
        maxDB: db[1],
        onFrequencyRangeChange: setHz,
        minHz: band[0],
        maxHz: band[1],
        palette: palettes[palette],
      },
    };
  }
  const renderPanel = useCallback(panel, [settings, hz, scale, palette, db, showLegend]);
  return { settings, panel: renderPanel, resetBand: () => setHz(undefined) };
}
