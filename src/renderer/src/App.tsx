import { useEffect, useState } from 'react'
import { ChevronRight, FileSearch, FolderOpen, LayoutDashboard, LoaderCircle, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { formatBytes, formatDate, formatReadingDate } from './format'
import { StorageCard } from './StorageCard'
import { RecycleBinPage } from './RecycleBinPage'
import type { FileScanProgress, FileScanResult } from '../../shared/progress'
import type { SavedFiles } from '../../shared/snapshots'
import { APP_NAME } from '../../shared/branding'
import brandIcon from './assets/w-cleaner.svg'

type FilePage = 'temp' | 'large'
type Page = 'overview' | FilePage | 'recycle-bin'

const navigation = [
  { id: 'overview', label: 'Resumen', icon: LayoutDashboard },
  { id: 'temp', label: 'Archivos temporales', icon: Trash2 },
  { id: 'large', label: 'Archivos grandes', icon: FileSearch },
  { id: 'recycle-bin', label: 'Papelera', icon: Trash2 }
] as const

const pageDescriptions: Record<Page, string> = {
  overview: 'Consulta cuánto espacio tienes y qué lo está ocupando.',
  temp: 'Revisa archivos de %TEMP% con más de 24 horas sin cambios.',
  large: 'Busca archivos de al menos 250 MB en Escritorio, Descargas, Documentos y Videos.',
  'recycle-bin': 'Consulta los elementos de tu Papelera y vacíala para recuperar espacio.'
}

export default function App() {
  const [page, setPage] = useState<Page>('overview')
  const [results, setResults] = useState<Partial<Record<FilePage, FileScanResult>>>({})
  const [savedFiles, setSavedFiles] = useState<SavedFiles>({})
  const [fileProgress, setFileProgress] = useState<Omit<FileScanProgress, 'files'>>()
  const [selection, setSelection] = useState<Record<FilePage, Set<string>>>({
    temp: new Set(),
    large: new Set()
  })
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ text: string; error?: boolean }>()
  const [revision, setRevision] = useState(0)
  const [recycleBinOpened, setRecycleBinOpened] = useState(false)
  const [recycleBinRevision, setRecycleBinRevision] = useState(0)

  useEffect(() => {
    let current = true
    void window.cleaner.readSavedFiles().then((saved) => {
      if (current) setSavedFiles(saved)
    }).catch(() => {})
    return () => { current = false }
  }, [])

  function navigate(next: Page) {
    if (next === 'recycle-bin') setRecycleBinOpened(true)
    setPage(next)
    setMessage(undefined)
  }

  function updateSelection(kind: FilePage, ids: Set<string>) {
    setSelection((previous) => ({ ...previous, [kind]: ids }))
  }

  async function readFiles(kind: FilePage): Promise<FileScanResult> {
    const previousResult = results[kind]
    setResults((previous) => ({ ...previous, [kind]: { files: [], truncated: false } }))
    setFileProgress({ folder: '', inspected: 0 })
    const read = kind === 'temp' ? window.cleaner.scanTemp : window.cleaner.scanLargeFiles
    try {
      const result = await read(({ files, folder, inspected }) => {
        setFileProgress({ folder, inspected })
        if (!files.length) return
        setResults((previous) => ({
          ...previous,
          [kind]: { files: [...(previous[kind]?.files ?? []), ...files], truncated: false }
        }))
      })
      setResults((previous) => ({ ...previous, [kind]: result }))
      return result
    } catch (error) {
      setResults((previous) => ({ ...previous, [kind]: previousResult }))
      throw error
    } finally {
      setFileProgress(undefined)
    }
  }

  async function scan(kind: FilePage) {
    setBusy('Buscando archivos…')
    navigate(kind)
    updateSelection(kind, new Set())
    try {
      const result = await readFiles(kind)
      updateSelection(kind, new Set(kind === 'temp' ? result.files.map(({ id }) => id) : []))
    } catch (cause) {
      updateSelection(kind, selection[kind])
      setMessage({ text: cause instanceof Error ? cause.message : 'No se pudo completar el análisis.', error: true })
    } finally {
      setBusy('')
    }
  }

  function removeFromResults(kind: FilePage, removedIds: string[]) {
    if (!removedIds.length) return
    const removed = new Set(removedIds)
    setResults((previous) => {
      const current = previous[kind]
      if (!current) return previous
      return { ...previous, [kind]: { ...current, files: current.files.filter(({ id }) => !removed.has(id)) } }
    })
    setSelection((previous) => ({
      ...previous,
      [kind]: new Set([...previous[kind]].filter((id) => !removed.has(id)))
    }))
    setRevision((previous) => previous + 1)
  }

  async function remove(kind: FilePage) {
    if (!results[kind]) return
    const ids = [...selection[kind]]
    if (!ids.length) return
    if (kind === 'temp' && !window.confirm(`¿Eliminar definitivamente ${ids.length} archivos temporales?`)) return
    setBusy(kind === 'large' ? 'Enviando archivos a la Papelera…' : 'Eliminando temporales…')
    setMessage(undefined)

    try {
      if (kind === 'large') {
        const { movedIds, skipped } = await window.cleaner.trashLargeFiles(ids)
        if (!movedIds.length && !skipped) return
        removeFromResults(kind, movedIds)
        if (movedIds.length) setRecycleBinRevision((previous) => previous + 1)
        const summary = `Archivos enviados a la Papelera: ${movedIds.length}.`
        const failures = skipped ? ` ${skipped} no se pudieron mover. Vuelve a buscar si cambiaron de ubicación o cierra los programas que los estén usando.` : ''
        setMessage({ text: summary + failures, error: !movedIds.length })
      } else {
        const { deletedIds, bytesFreed, skipped } = await window.cleaner.deleteTempFiles(ids)
        removeFromResults(kind, deletedIds)
        setMessage({
          text: `Se eliminaron ${deletedIds.length} archivos (${formatBytes(bytesFreed)}).${skipped ? ` Se omitieron ${skipped}.` : ''}`,
          error: !deletedIds.length && skipped > 0
        })
      }
    } catch (cause) {
      setMessage({ text: cause instanceof Error ? cause.message : 'No se pudieron procesar los archivos.', error: true })
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><img className="brand-mark" src={brandIcon} alt="" />{APP_NAME}</div>
        <nav aria-label="Navegación principal">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button key={id} className="nav-item" aria-current={page === id ? 'page' : undefined}
              disabled={!!busy} onClick={() => navigate(id)}>
              <Icon size={20} /> {label}
            </button>
          ))}
        </nav>
        <div className="local"><ShieldCheck size={18} /> Solo en este dispositivo</div>
      </aside>

      <main className="content">
        <header className="page-heading">
          <h1>{navigation.find(({ id }) => id === page)?.label}</h1>
          <p>{pageDescriptions[page]}</p>
        </header>

        {message && <div className={`message ${message.error ? 'message-error' : ''}`} role={message.error ? 'alert' : 'status'}>{message.text}</div>}
        <div hidden={page !== 'overview'}>
            <StorageCard revision={revision} />
            <div className="tool-grid">
              <ToolCard kind="temp" title="Archivos temporales" description="Revisa y elimina temporales antiguos de tu perfil." onOpen={() => navigate('temp')} />
              <ToolCard kind="large" title="Archivos grandes" description="Encuentra los archivos más pesados y elige cuáles enviar a la Papelera." onOpen={() => navigate('large')} />
            </div>
        </div>
        {recycleBinOpened && (
          <div hidden={page !== 'recycle-bin'}>
            <RecycleBinPage busy={!!busy} revision={recycleBinRevision}
              onBusy={setBusy} onChanged={() => setRevision((previous) => previous + 1)} />
          </div>
        )}
        {(page === 'temp' || page === 'large') && (
          <FileResults key={page} kind={page} result={results[page] ?? savedFiles[page]?.data}
            savedAt={results[page] ? undefined : savedFiles[page]?.savedAt}
            selected={selection[page]} busy={!!busy} progress={fileProgress}
            onSelect={(ids) => updateSelection(page, ids)} onScan={() => void scan(page)} onRemove={() => void remove(page)} />
        )}
      </main>
      {busy && <div className="busy-pill" role="status"><LoaderCircle className="spin" size={18} /> {busy}</div>}
    </div>
  )
}

function ToolCard({ kind, title, description, onOpen }: {
  kind: FilePage
  title: string
  description: string
  onOpen: () => void
}) {
  return (
    <button className={`tool-card accent-${kind}`} onClick={onOpen}>
      <span className="tool-icon">{kind === 'temp' ? <Trash2 size={21} /> : <FileSearch size={21} />}</span>
      <span className="tool-copy"><strong>{title}</strong><span>{description}</span></span>
      <ChevronRight size={20} />
    </button>
  )
}

function FileResults({ kind, result, savedAt, selected, busy, progress, onSelect, onScan, onRemove }: {
  kind: FilePage
  result?: FileScanResult
  savedAt?: number
  selected: Set<string>
  busy: boolean
  progress?: Omit<FileScanProgress, 'files'>
  onSelect: (ids: Set<string>) => void
  onScan: () => void
  onRemove: () => void
}) {
  const files = result?.files ?? []
  const selectedBytes = files.reduce((sum, file) => sum + (selected.has(file.id) ? file.size : 0), 0)
  const allSelected = files.length > 0 && selected.size === files.length

  function toggle(id: string) {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onSelect(next)
  }

  return (
    <>
      <section className="results-card" aria-label="Resultados" aria-busy={busy}>
        <div className="results-toolbar">
          <div>
            <strong>{result ? `Archivos encontrados: ${files.length}` : 'Resultados del análisis'}</strong>
            {savedAt !== undefined && <p>Lectura guardada del {formatReadingDate(savedAt)}. Actualiza para seleccionar archivos.</p>}
            {progress && <p>Revisando {progress.folder || 'carpetas'} · {progress.inspected.toLocaleString('es-MX')} elementos revisados</p>}
            {result?.truncated && <p>Se alcanzó el límite de resultados.</p>}
          </div>
          <button className="primary-button" disabled={busy} onClick={onScan}>
            <RefreshCw size={16} /> {result && !progress ? 'Actualizar' : kind === 'temp' ? 'Analizar temporales' : 'Buscar archivos grandes'}
          </button>
        </div>

        {files.length > 0 ? (
          <>
            <div className="file-list">
              <table>
                <thead><tr>
                  <th><input type="checkbox" aria-label="Seleccionar todos" checked={allSelected} disabled={busy || savedAt !== undefined}
                    onChange={() => onSelect(new Set(allSelected ? [] : files.map(({ id }) => id)))} /></th>
                  <th>Nombre</th><th>Ubicación</th><th>Modificado</th><th>Tamaño</th>
                </tr></thead>
                <tbody>
                  {files.map((file) => (
                    <tr key={file.id}>
                      <td><input type="checkbox" aria-label={`Seleccionar ${file.name}`} checked={selected.has(file.id)}
                        disabled={busy || savedAt !== undefined} onChange={() => toggle(file.id)} /></td>
                      <td title={file.name}>{file.name}</td>
                      <td title={file.location}>{file.location}</td>
                      <td>{formatDate(file.modifiedAt)}</td>
                      <td>{formatBytes(file.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="results-toolbar selection-toolbar">
              <span>{selected.size} seleccionados · {formatBytes(selectedBytes)}</span>
              <button className="danger-button" disabled={busy || savedAt !== undefined || !selected.size} onClick={onRemove}>
                <Trash2 size={17} /> {kind === 'large' ? 'Enviar a la Papelera' : 'Eliminar temporales'}
              </button>
            </div>
          </>
        ) : (
          <div className="empty-state">
            <FolderOpen size={32} />
            <p>{progress ? 'Los archivos aparecerán aquí conforme se encuentren.' : busy ? 'Procesando archivos…' : result ? 'No hay archivos que mostrar.' : 'Inicia un análisis para ver los archivos aquí.'}</p>
          </div>
        )}
      </section>
      {kind === 'large' && <p className="page-note">Puedes restaurar los archivos desde la Papelera. Vacíala cuando quieras recuperar el espacio.</p>}
    </>
  )
}
