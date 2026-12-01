// Gerador de PDF mínimo, sem dependência: texto em Helvetica e linhas, páginas
// A4. O arquivo sai 100% ASCII (acentos viram escapes octais do WinAnsi), então
// atravessa a mesma porta de texto do backup — navegador e APK (regra 36) —
// sem codificação binária no caminho.

export interface PdfText { kind: 'text'; x: number; y: number; size: number; text: string; bold?: boolean; align?: 'left' | 'right' }
export interface PdfLine { kind: 'line'; x1: number; y1: number; x2: number; y2: number; width?: number; gray?: number }
export type PdfItem = PdfText | PdfLine

export const A4 = { width: 595.28, height: 841.89 }

/** Largura aproximada da Helvetica (média por caractere), para alinhar à direita. */
export function textWidth(text: string, size: number, bold = false): number {
  let units = 0
  for (const ch of text) {
    if ('il.,:;|!\'ìíÍ'.includes(ch)) units += 278
    else if ('ft()[]rI- '.includes(ch)) units += ch === ' ' ? 278 : 333
    else if ('mwMW'.includes(ch)) units += 833
    else if (/[A-ZÀ-Ý]/.test(ch)) units += 667
    else if (/\d/.test(ch)) units += 556
    else units += 556
  }
  return (units / 1000) * size * (bold ? 1.05 : 1)
}

/** Texto em string literal de PDF: escapa parênteses e barra, e acentos em octal (WinAnsi = Latin-1 nesse trecho). */
export function pdfString(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if (ch === '(' || ch === ')' || ch === '\\') out += '\\' + ch
    else if (code >= 32 && code < 127) out += ch
    else if (code >= 160 && code <= 255) out += '\\' + code.toString(8).padStart(3, '0')
    else if (ch === '—' || ch === '–') out += '-'
    else if (ch === ' ') out += ' '
    else out += '?'
  }
  return `(${out})`
}

const num = (v: number) => (Math.round(v * 100) / 100).toString()

function pageStream(items: PdfItem[]): string {
  const ops: string[] = []
  for (const it of items) {
    if (it.kind === 'line') {
      ops.push(`${num(it.gray ?? 0.75)} G ${num(it.width ?? 0.6)} w ${num(it.x1)} ${num(it.y1)} m ${num(it.x2)} ${num(it.y2)} l S`)
    } else {
      const x = it.align === 'right' ? it.x - textWidth(it.text, it.size, it.bold) : it.x
      ops.push(`BT /${it.bold ? 'F2' : 'F1'} ${num(it.size)} Tf ${num(x)} ${num(it.y)} Td ${pdfString(it.text)} Tj ET`)
    }
  }
  return ops.join('\n')
}

/** Monta o arquivo inteiro. `pages` é uma lista de páginas, cada uma com seus itens em coordenadas PDF (origem embaixo à esquerda). */
export function buildPdf(pages: PdfItem[][], title = 'Documento'): string {
  const objects: string[] = []
  const add = (body: string) => { objects.push(body); return objects.length }
  const catalog = add('')
  const pagesObj = add('')
  const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const kids: number[] = []
  for (const items of pages) {
    const stream = pageStream(items)
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${content} 0 R >>`))
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`
  const info = add(`<< /Title ${pdfString(title)} /Producer (AssistFin) >>`)

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}
