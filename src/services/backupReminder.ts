import type { AppState } from '../models/types'
import { fromISO, isCalendarDate, todayISO } from '../utils/format'

// O app é 100% local: perder o celular é perder o histórico. O backup existe,
// mas depende de o usuário lembrar — então o app lembra, sem nuvem nenhuma.

/** Sem cópia por este tempo, o lembrete aparece. */
export const BACKUP_EVERY_DAYS = 30
/** Quem nunca fez backup é lembrado depois de uma semana de uso. */
export const FIRST_BACKUP_AFTER_DAYS = 7
/** "Agora não" adia por uma semana. */
export const BACKUP_SNOOZE_DAYS = 7

const daysBetween = (from: string, to: string) =>
  Math.round((fromISO(to).getTime() - fromISO(from).getTime()) / 86400000)

export interface BackupStatus {
  /** Dia do último backup, quando houve. */
  lastBackupAt?: string
  /** Dias desde o último backup; null quando nunca houve. */
  daysSince: number | null
  /** Mostrar o lembrete agora. */
  due: boolean
}

export function backupStatus(state: AppState, today = todayISO()): BackupStatus | null {
  if (state.settings.demo) return null
  const dates = state.transactions.map(t => t.date).filter(d => isCalendarDate(d) && d <= today).sort()
  if (!dates.length) return null
  const last = state.settings.lastBackupAt
  const snoozed = state.settings.backupReminderSnoozedUntil
  const quiet = !!snoozed && isCalendarDate(snoozed) && today < snoozed
  if (last && isCalendarDate(last) && last <= today) {
    const daysSince = daysBetween(last, today)
    return { lastBackupAt: last, daysSince, due: !quiet && daysSince >= BACKUP_EVERY_DAYS }
  }
  return { daysSince: null, due: !quiet && daysBetween(dates[0], today) >= FIRST_BACKUP_AFTER_DAYS }
}

export function backupStatusText(status: BackupStatus | null): string {
  if (!status) return 'Seus dados ficam só aqui: salve uma cópia de vez em quando'
  if (status.daysSince === null) return 'Você ainda não salvou nenhuma cópia'
  if (status.daysSince === 0) return 'Último backup hoje'
  return status.daysSince === 1 ? 'Último backup ontem' : `Último backup há ${status.daysSince} dias`
}
