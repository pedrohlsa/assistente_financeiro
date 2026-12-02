// Escolher o imóvel (e a unidade) de um lançamento com um toque. Grava na
// ORIGEM ("Cardoso Quintão · Apt 202"), que é o que o painel do imóvel lê.
import React from 'react'
import { useStore } from '../store/store'
import { Chip, ChipRow } from './design'
import { propertyMatch, propertyOrigin } from '../services/properties'
import { isDriver } from '../services/profile'

export function PropertyPicker({ origin, onChange }: { origin: string; onChange: (origin: string) => void }) {
  const { state } = useStore()
  const imoveis = state.properties || []
  if (!imoveis.length || isDriver(state.settings)) return null
  const atual = propertyMatch(imoveis, { origin })
  return (
    <div className="field full">
      <span className="tiny">Imóvel (opcional)</span>
      <ChipRow label="Imóvel" wrap>
        {imoveis.map(p => (
          <Chip key={p.id} selected={atual?.property.id === p.id}
            onClick={() => onChange(atual?.property.id === p.id ? '' : propertyOrigin(p))}>{p.name}</Chip>
        ))}
      </ChipRow>
      {atual && (atual.property.units || []).length > 0 && (
        <ChipRow label="Unidade" wrap>
          <Chip selected={!atual.unit} onClick={() => onChange(propertyOrigin(atual.property))}>O imóvel todo</Chip>
          {(atual.property.units || []).map(u => (
            <Chip key={u} selected={atual.unit === u} onClick={() => onChange(propertyOrigin(atual.property, u))}>{u}</Chip>
          ))}
        </ChipRow>
      )}
    </div>
  )
}
