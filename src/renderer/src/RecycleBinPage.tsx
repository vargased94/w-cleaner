import { useCallback, useEffect, useRef, useState } from 'react'
import { File, Folder, RefreshCw, Trash2 } from 'lucide-react'
import type { RecycleBinContents } from '../../shared/recycle-bin'
import { formatBytes, formatReadingDate } from './format'

type Props = {
  busy: boolean
  revision: number
  onBusy: (message: string) => void
  onChanged: () => void
}

const dateFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })

export function RecycleBinPage({ busy, revision, onBusy, onChanged }: Props) {
  const [contents, setContents] = useState<RecycleBinContents>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [requiresRefresh, setRequiresRefresh] = useState(false)
  const [readRevision, setReadRevision] = useState(revision)
  const [savedAt, setSavedAt] = useState<number>()
  const request = useRef(0)
  const initialRevision = useRef(revision)
  const lastContents = useRef<RecycleBinContents>()

  const refresh = useCallback(async (currentRevision: number, force = false) => {
    const id = ++request.current
    setLoading(true)
    setContents(undefined)
    try {
      if (!force) {
        const saved = await window.cleaner.readSavedRecycleBin().catch(() => undefined)
        if (request.current !== id) return
        if (saved) {
          lastContents.current = saved.data
          setContents(saved.data)
          setSavedAt(saved.savedAt)
          return
        }
      }
      const current = await window.cleaner.listRecycleBinItems(({ total, items }) => {
        if (request.current !== id) return
        setContents((previous) => ({ total, items: [...(previous?.items ?? []), ...items] }))
      })
      if (request.current !== id) return
      lastContents.current = current
      setContents(current)
      setSavedAt(undefined)
      setReadRevision(currentRevision)
      setRequiresRefresh(false)
    } catch {
      if (request.current !== id) return
      setContents(lastContents.current)
      setError('No se pudo consultar la Papelera. Intenta actualizar.')
    } finally {
      if (request.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh(initialRevision.current)
    return () => { request.current++ }
  }, [refresh])

  const count = contents?.total
  const items = contents?.items ?? []

  async function empty() {
    setError('')
    setNotice('')
    onBusy('Vaciando la Papelera…')
    try {
      const remaining = await window.cleaner.emptyRecycleBin()
      if (remaining === null) return
      onChanged()
      if (remaining === 0) {
        const emptyContents = { total: 0, items: [] }
        lastContents.current = emptyContents
        setContents(emptyContents)
        setReadRevision(revision)
        setRequiresRefresh(false)
        setNotice('La Papelera se vació.')
      } else {
        setRequiresRefresh(true)
        setError('La Papelera todavía contiene elementos. Pulsa Actualizar para verlos.')
      }
    } catch {
      onChanged()
      setRequiresRefresh(true)
      setError('No se pudo confirmar el vaciado. Pulsa Actualizar para consultar el contenido.')
    } finally {
      onBusy('')
    }
  }

  return (
    <>
      {error && <p className="message message-error" role="alert">{error}</p>}
      {notice && <p className="message" role="status">{notice}</p>}
      <section className="results-card" aria-label="Estado de la Papelera" aria-busy={loading || busy}>
        <div className="results-toolbar">
          <div>
            <strong>Papelera de Windows</strong>
            {count !== undefined && <p role="status">{loading ? `${items.length.toLocaleString('es-MX')} de ` : ''}{count.toLocaleString('es-MX')} {count === 1 ? 'elemento' : 'elementos'}</p>}
          </div>
          <button className="quiet-button" disabled={loading || busy} onClick={() => {
            setError('')
            setNotice('')
            void refresh(revision, true)
          }}>
            <RefreshCw className={loading ? 'spin' : ''} size={16} /> Actualizar
          </button>
        </div>
        {!loading && savedAt !== undefined && (
          <p className="recycle-bin-limit">Lectura guardada del {formatReadingDate(savedAt)}. Actualiza para consultar el contenido actual.</p>
        )}
        {!loading && (requiresRefresh || revision !== readRevision) && (
          <p className="recycle-bin-limit" role="status">La Papelera pudo cambiar. Pulsa Actualizar para consultar la lista actual.</p>
        )}
        {items.length > 0 ? (
          <div className="file-list">
            <table className="recycle-bin-table" aria-label="Elementos en la Papelera">
              <thead><tr><th>Nombre</th><th>Ubicación original</th><th>Eliminado</th><th>Tamaño</th></tr></thead>
              <tbody>
                {items.map((item, index) => {
                  const Icon = item.isFolder ? Folder : File
                  const timestamp = item.deletedAt ? Date.parse(item.deletedAt) : NaN
                  return (
                    <tr key={index}>
                      <td><span className="recycle-bin-name" title={item.name}><Icon size={17} aria-hidden="true" />{item.name || 'Nombre no disponible'}</span>
                        <small>{item.isFolder ? 'Carpeta' : 'Archivo'}</small></td>
                      <td title={item.originalLocation ?? undefined}>{item.originalLocation ?? 'No disponible'}</td>
                      <td>{Number.isFinite(timestamp) ? dateFormat.format(timestamp) : 'No disponible'}</td>
                      <td>{typeof item.size === 'number' ? formatBytes(item.size) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state">
            <Trash2 size={32} />
            <p role="status">
              {loading ? 'Consultando la Papelera…' :
                count === 0 ? 'La Papelera está vacía.' : 'Los detalles no están disponibles.'}
            </p>
          </div>
        )}
        {!loading && count !== undefined && count > items.length && (
          <p className="recycle-bin-limit">Se muestran {items.length.toLocaleString('es-MX')} de {count.toLocaleString('es-MX')} elementos. Vaciar la Papelera elimina todos.</p>
        )}
        <div className="results-toolbar selection-toolbar">
          <span className="muted">Los elementos se eliminan definitivamente al vaciarla.</span>
          <button className="danger-button" disabled={loading || busy || savedAt !== undefined || requiresRefresh || (!count && revision === readRevision)} onClick={empty}>
            <Trash2 size={17} /> Vaciar Papelera
          </button>
        </div>
      </section>
    </>
  )
}
