import { GARMENTS, PART_DEFAULT_COLOR, type GarmentColors, type GarmentKind } from '@ivamarg/shared';

/** Boneco da peça com a cor de cada parte (mesmos desenhos do PDF da OP). */
export function GarmentFigure({ colors, width = 120 }: { colors: GarmentColors; width?: number }) {
  const g = GARMENTS[colors.garment];
  return (
    <svg viewBox={`0 0 200 ${g.height}`} width={width} role="img" aria-label={`${g.label}: ${g.parts.map((p) => `${p.label} ${colors.parts[p.key] ?? PART_DEFAULT_COLOR}`).join(', ')}`}>
      {g.parts.map((p) => <path key={p.key} d={p.d} fill={colors.parts[p.key] ?? PART_DEFAULT_COLOR} stroke="#334155" strokeWidth={2} strokeLinejoin="round" />)}
    </svg>
  );
}

/** Escolha da figura e da cor de cada parte; null = sem boneco. */
export function GarmentEditor({ value, onChange, disabled }: { value: GarmentColors | null; onChange: (v: GarmentColors | null) => void; disabled?: boolean }) {
  const pick = (garment: GarmentKind | '') => onChange(garment ? { garment, parts: Object.fromEntries(GARMENTS[garment].parts.map((p) => [p.key, value?.parts[p.key] ?? PART_DEFAULT_COLOR])) } : null);
  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="space-y-2">
        <label className="block text-xs text-slate-500">
          Boneco (cores por parte)
          <select disabled={disabled} value={value?.garment ?? ''} onChange={(e) => pick(e.target.value as GarmentKind | '')} className="mt-1 block rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-900">
            <option value="">Sem boneco</option>
            {Object.entries(GARMENTS).map(([k, g]) => <option key={k} value={k}>{g.label}</option>)}
          </select>
        </label>
        {value && GARMENTS[value.garment].parts.map((p) => (
          <label key={p.key} className="flex items-center gap-2 text-sm">
            <input type="color" disabled={disabled} value={value.parts[p.key] ?? PART_DEFAULT_COLOR} onChange={(e) => onChange({ ...value, parts: { ...value.parts, [p.key]: e.target.value } })} className="h-8 w-10 cursor-pointer rounded border border-slate-300" />
            {p.label}
          </label>
        ))}
      </div>
      {value && <GarmentFigure colors={value} />}
    </div>
  );
}
