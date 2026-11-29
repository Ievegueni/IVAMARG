import { getSetting } from './settings';

/** Logótipo da empresa (backoffice `company.logo`, data URL) como buffer para o PDFKit; null se não houver. */
export async function companyLogo(): Promise<Buffer | null> {
  const logo = await getSetting('company.logo', '');
  return typeof logo === 'string' && logo.startsWith('data:image/') ? Buffer.from(logo.split(',')[1], 'base64') : null;
}

/** Desenha o logótipo; devolve false se não houver ou for inválido. */
export function drawLogo(doc: PDFKit.PDFDocument, logo: Buffer | null, x: number, y: number, fit: [number, number]) {
  if (!logo) return false;
  try {
    doc.image(logo, x, y, { fit });
    return true;
  } catch {
    return false; // logótipo inválido: ignora
  }
}
