// Ícones de categorias por identificador persistido. Nomes livres usam a inicial.
import React from 'react'
import {
  Banknote,
  Building2,
  Plane,
  ShoppingCart,
  Wine,
  Zap,
  BriefcaseBusiness,
  CarFront,
  CreditCard,
  Fuel,
  Gamepad2,
  Hammer,
  House,
  KeyRound,
  Landmark,
  Laptop,
  Package,
  ParkingCircle,
  Receipt,
  Route,
  Scissors,
  ShoppingBag,
  Sparkles,
  Tag,
  Utensils,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
const icons: Record<string, LucideIcon> = {
  corridas: CarFront,
  salario: BriefcaseBusiness,
  aluguel: KeyRound,
  freelance: Laptop,
  vendas: Tag,
  'outros-in': Banknote,
  combustivel: Fuel,
  alimentacao: Utensils,
  manutencao: Wrench,
  'aluguel-veiculo': CarFront,
  estacionamento: ParkingCircle,
  pedagio: Route,
  assinaturas: CreditCard,
  casa: House,
  obra: Hammer,
  lazer: Gamepad2,
  compras: ShoppingBag,
  autocuidado: Sparkles,
  'outros-out': Package,
  contas: Zap,
  mercado: ShoppingCart,
  saidas: Wine,
  viagem: Plane,
  'imovel-investimento': Building2,
  reserva: Landmark,
  atendimentos: Scissors,
  'venda-produtos': Tag,
  'material-produtos': Package,
  'despesas-salao': Receipt,
}
export function CategoryIcon({ id, name }: { id: string; name: string }) {
  const Graphic = icons[id]
  return (
    <span className="category-symbol" aria-hidden="true">
      {Graphic ? <Graphic size={18} /> : name.trim().charAt(0).toLocaleUpperCase('pt-BR')}
    </span>
  )
}
