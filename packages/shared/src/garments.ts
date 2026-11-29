// Boneco da peça: figura simples dividida em partes, cada uma com a sua cor (linha da encomenda → OP).
// Os mesmos caminhos SVG são desenhados no browser e no PDF (PDFKit aceita paths SVG).

export type GarmentPart = { key: string; label: string; d: string };
export type Garment = { label: string; height: number; parts: GarmentPart[] }; // largura 200; partes pela ordem de desenho

export const GARMENTS = {
  SHIRT: {
    label: 'Camisa / pólo',
    height: 220,
    parts: [
      { key: 'sleeves', label: 'Mangas', d: 'M50 58 L62 38 L22 60 L8 130 L34 136 L50 92 Z M150 58 L138 38 L178 60 L192 130 L166 136 L150 92 Z' },
      { key: 'cuffs', label: 'Punhos', d: 'M8 130 L34 136 L31 150 L5 144 Z M192 130 L166 136 L169 150 L195 144 Z' },
      { key: 'body', label: 'Corpo', d: 'M62 38 L138 38 L150 58 L150 212 L50 212 L50 58 Z' },
      { key: 'pockets', label: 'Bolsos', d: 'M64 80 L88 80 L88 106 L64 106 Z M112 80 L136 80 L136 106 L112 106 Z' },
      { key: 'collar', label: 'Gola', d: 'M78 38 L100 62 L122 38 L112 30 L100 44 L88 30 Z' },
    ],
  },
  COAT: {
    label: 'Bata / casaco',
    height: 300,
    parts: [
      { key: 'sleeves', label: 'Mangas', d: 'M48 52 L62 30 L20 56 L4 200 L32 204 L50 100 Z M152 52 L138 30 L180 56 L196 200 L168 204 L150 100 Z' },
      { key: 'body', label: 'Corpo', d: 'M62 30 L138 30 L152 52 L156 290 L44 290 L48 52 Z' },
      { key: 'pockets', label: 'Bolsos', d: 'M60 200 L92 200 L92 236 L60 236 Z M108 200 L140 200 L140 236 L108 236 Z M112 70 L134 70 L134 92 L112 92 Z' },
      { key: 'collar', label: 'Gola / lapelas', d: 'M74 30 L100 80 L126 30 L114 24 L100 50 L86 24 Z' },
    ],
  },
  TROUSERS: {
    label: 'Calça',
    height: 300,
    parts: [
      { key: 'legs', label: 'Pernas', d: 'M44 30 L156 30 L164 290 L110 290 L100 110 L90 290 L36 290 Z' },
      { key: 'pockets', label: 'Bolsos', d: 'M50 34 L76 34 L58 70 L50 70 Z M150 34 L124 34 L142 70 L150 70 Z' },
      { key: 'waistband', label: 'Cós', d: 'M44 10 L156 10 L156 30 L44 30 Z' },
    ],
  },
} as const satisfies Record<string, Garment>;

export type GarmentKind = keyof typeof GARMENTS;
/** Cores da linha da encomenda: tipo de figura + cor (#rrggbb) por parte. */
export type GarmentColors = { garment: GarmentKind; parts: Record<string, string> };
export const PART_DEFAULT_COLOR = '#ffffff';
