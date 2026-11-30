// Composições editoriais em traço. O fundo transparente e currentColor acompanham o tema.
export type Scene =
  | 'driver'
  | 'autonomo'
  | 'clt'
  | 'negocio'
  | 'other'
  | 'movimentos'
  | 'metas'
  | 'planejamento'
  | 'cartoes'
  | 'agenda'
  | 'clientes'
  | 'sucesso'
export const artwork: Record<Scene, string> = {
  driver:
    'M8 44q4-9 15-10l8-12h22l10 13 12 3v11H9z M28 34l7-9h13v9z M38 29a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M36 34q2-4 6-2l3 1 M52 25l7 9h-7z M18 48a6 6 0 1 0 12 0a6 6 0 1 0-12 0 M54 48a6 6 0 1 0 12 0a6 6 0 1 0-12 0',
  autonomo:
    'M9 49h62 M17 49V29h46v20 M12 29l6-13h43l7 13q-4 7-10 0-5 7-11 0-5 7-11 0-6 7-12 0-5 6-12 0z M26 37h12v12 M47 38h9 M42 32a3 3 0 1 0 6 0a3 3 0 1 0-6 0 M40 42v-4q5-5 10 0l5 1',
  clt: 'M12 49h55 M21 48l2-13q1-5 9-7l7 5 7-5q8 1 9 7l3 13 M31 18q-1-9 8-9t8 10q-1 9-8 9t-8-10z M31 17q6 0 10-5l6 5 M33 30l5 12 6-12 M35 41h8v6h-8z M56 21h11v15h-9',
  negocio:
    'M8 44q10-18 28-2l-2 5H12z M14 36q2-8 11-7t14 8 M40 47l9-17 10 6 8 12 M49 30l-10 7-9-2m11 4 10-4 M46 22a6 6 0 1 0 12 0a6 6 0 1 0-12 0 M47 18q4-10 12-1l2 7 M14 48v6m19-6v6',
  other:
    'M12 49h57 M21 49l2-15q1-4 8-6l6 4 6-4q6 1 9 7 M29 18q0-8 8-8t8 8q0 9-8 9t-8-9z M29 17q-3-8 3-8 4-5 8-1 7-2 6 9 M29 36l6 6 11-1 M45 34l15-4 4 15-16 4z M56 42l9-3',
  movimentos: 'M17 21l37-5 6 33-37 6z M21 23h40v27H21z M27 31h18m-18 7h12m9 4h7',
  metas: 'M12 49q10-12 23-9t32-8 M35 39V14l24 5-24 8 M13 51h54',
  planejamento: 'M17 20h46v31H17z M17 29h46 M26 15v9m27-9v9 M25 37h6m6 0h6m6 0h6m-30 7h6m6 0h6',
  cartoes: 'M13 22l41-8 6 30-41 8z M24 26h44v25H24z M25 34h42 M30 44h11',
  agenda: 'M15 18h35v31H15z M16 26h34 M23 14v8m18-8v8 M44 42a11 11 0 1 0 22 0a11 11 0 1 0-22 0 M55 35v7l5 3',
  clientes: 'M16 47q2-13 14-13t15 13 M22 24a8 8 0 1 0 16 0a8 8 0 1 0-16 0 M46 22a7 7 0 1 1 4 13q13-2 16 11',
  sucesso: 'M22 32a18 18 0 1 0 36 0a18 18 0 1 0-36 0 M31 32l7 7 13-15',
}

export { default as brandIcon } from './marca.svg'
export { default as adaptiveForeground } from './foreground.svg'
export { default as splash } from './splash.svg'
