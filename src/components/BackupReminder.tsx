import { HardDriveDownload } from 'lucide-react'
import { useStore } from '../store/store'
import { useToast } from './ui'
import { backupJson } from '../services/financialExports'
import { saveTextFile } from '../services/exportFile'
import { BACKUP_SNOOZE_DAYS, backupStatus } from '../services/backupReminder'
import { addDays, todayISO } from '../utils/format'

/** Lembrete da Home. Salva o backup aqui mesmo, sem mandar o usuário para outra tela. */
export function BackupReminder() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const status = backupStatus(state)
  if (!status?.due) return null

  const save = async () => {
    const today = todayISO()
    const out = await saveTextFile(`assistfin-backup-${today}.json`, 'application/json', backupJson(state))
    if (!out.ok) {
      if (!out.cancelled) toast({ text: `Não consegui salvar o backup. ${out.error || ''}`.trim() })
      return
    }
    dispatch({ type: 'settings', patch: { lastBackupAt: today, backupReminderSnoozedUntil: undefined } })
    toast({ text: out.where ? `Backup salvo em ${out.where}.` : 'Backup salvo.' })
  }

  return (
    <section className="card stack backup-reminder" aria-labelledby="backup-reminder-title">
      <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
        <HardDriveDownload size={20} aria-hidden="true" />
        <div className="grow">
          <h3 id="backup-reminder-title">
            {status.daysSince === null ? 'Salve uma cópia dos seus dados' : `Faz ${status.daysSince} dias desde o último backup`}
          </h3>
          <p className="small muted">Tudo fica só neste aparelho. Se o celular for perdido ou formatado, o histórico vai junto.</p>
        </div>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-primary btn-sm" onClick={save}>Fazer backup agora</button>
        <button className="btn btn-ghost btn-sm"
          onClick={() => dispatch({ type: 'settings', patch: { backupReminderSnoozedUntil: addDays(todayISO(), BACKUP_SNOOZE_DAYS) } })}>
          Agora não
        </button>
      </div>
    </section>
  )
}
