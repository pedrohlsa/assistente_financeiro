// Galeria local. O import condicional no App elimina a rota do build de produção.
import React, { useState } from 'react'
import { CalendarDays, Sun } from 'lucide-react'
import {
  Avatar,
  Button,
  Chip,
  ChipRow,
  Field,
  ListRow,
  Picker,
  ProfileCard,
  StatTile,
} from '../components/design'
import { DateField } from '../components/DateField'
import { EmptyState, MoneyInput, Sheet } from '../components/ui'
import { PROFILE_OPTIONS } from '../services/profile'
function Samples({ theme }: { theme: string }) {
  const [value, setValue] = useState(''),
    [date, setDate] = useState(''),
    [choice, setChoice] = useState('driver'),
    [period, setPeriod] = useState('Hoje'),
    [sheet, setSheet] = useState(false)
  return (
    <section data-theme={theme} className="preview stack">
      <h2>Tema {theme === 'dark' ? 'escuro' : 'claro'}</h2>
      <StatTile label="Sobra do mês" value="R$ 320,00" change="Após despesas confirmadas" />
      <ProfileCard profile="negocio" selected onClick={() => setSheet(true)} />
      <Field label="Valor">
        <MoneyInput value={value} onChange={setValue} />
      </Field>
      <DateField value={date} onChange={setDate} />
      <Picker
        label="Período"
        value={period}
        onChange={setPeriod}
        options={['Hoje', 'Ontem'].map((label) => ({ label, value: label, icon: <Sun size={16} /> }))}
      />
      <Picker
        label="Perfil"
        value={choice}
        onChange={setChoice}
        options={PROFILE_OPTIONS.map((p) => ({
          value: p,
          label: p,
          description: 'Perfil de trabalho',
          icon: <CalendarDays />,
        }))}
      />
      <ChipRow label="Períodos">
        {['Hoje', 'Ontem'].map((p) => (
          <Chip key={p} selected={p === period} onClick={() => setPeriod(p)}>
            {p}
          </Chip>
        ))}
      </ChipRow>
      <ListRow
        icon={<Avatar name="Ana Luz" />}
        title="Ana Luz"
        subtitle="Atendimento"
        value="R$ 180"
        onClick={() => setSheet(true)}
      />
      <EmptyState
        scene="metas"
        text="O que você quer guardar?"
        cta="Definir objetivo"
        onCta={() => setSheet(true)}
      />
      {(['primary', 'soft', 'ghost', 'danger'] as const).map((v) => (
        <Button key={v} variant={v} onClick={() => setSheet(true)}>
          Abrir folha
        </Button>
      ))}
      <Button disabled>Indisponível</Button>
      <Sheet
        open={sheet}
        title="Detalhe"
        onClose={() => setSheet(false)}
        footer={<Button onClick={() => setSheet(false)}>Concluir</Button>}
      >
        Conteúdo da folha.
      </Sheet>
    </section>
  )
}
export default function ComponentPreview() {
  return (
    <main className="app-shell stack">
      <h1>Componentes</h1>
      <Samples theme="light" />
      <Samples theme="dark" />
    </main>
  )
}
