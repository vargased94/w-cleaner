import { useCallback, useEffect, useRef, useState } from 'react'
import { HardDrive, RefreshCw } from 'lucide-react'
import type { StorageCapacity, StorageCategory, StorageSummary } from '../../shared/storage'
import { formatBytes, formatReadingDate } from './format'

type SegmentId = StorageCategory | 'free' | 'pending'

const labels: Record<SegmentId, string> = {
  documents: 'Documentos',
  pictures: 'Imágenes',
  media: 'Video y música',
  downloads: 'Descargas',
  desktop: 'Escritorio',
  windows: 'Windows',
  recycleBin: 'Papelera',
  applications: 'Aplicaciones',
  appData: 'Datos de aplicaciones',
  temporary: 'Temporales del usuario',
  profile: 'Otras carpetas del perfil',
  driveFiles: 'Otros archivos de la unidad',
  other: 'Uso sin identificar',
  free: 'Disponible',
  pending: 'Por revisar'
}

const categoryDetails = [
  ['Windows', 'Archivos del sistema, actualizaciones y recuperación. Incluye la memoria virtual y la hibernación.'],
  ['Papelera', 'Tamaño reportado por Windows para la Papelera de esta unidad.'],
  ['Aplicaciones', 'Archivos de programa en Program Files y en la carpeta de programas del usuario.'],
  ['Datos de aplicaciones', 'Configuraciones, datos y cachés encontrados en AppData y ProgramData.'],
  ['Temporales del usuario', 'Contenido de la carpeta temporal del usuario, incluidos los archivos recientes.'],
  ['Otras carpetas del perfil', 'Archivos accesibles del perfil que quedaron fuera de las categorías anteriores.'],
  ['Otros archivos de la unidad', 'Archivos y carpetas accesibles de la unidad, fuera del perfil y las ubicaciones ya clasificadas.'],
  ['Uso sin identificar', 'Diferencia entre el espacio usado de la unidad y lo que se pudo medir. Puede incluir archivos protegidos de Windows, puntos de restauración, datos de otros usuarios y espacio que NTFS usa para administrar los archivos.']
] as const

const gapReasons = {
  protected: 'Acceso restringido',
  unreadable: 'Lectura no disponible',
  limit: 'Límite del análisis'
}

export function StorageCard({ revision }: { revision: number }) {
  const [storage, setStorage] = useState<StorageSummary>()
  const [capacity, setCapacity] = useState<StorageCapacity>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [diagnosing, setDiagnosing] = useState(false)
  const [diagnosisMessage, setDiagnosisMessage] = useState('')
  const [progress, setProgress] = useState<{ location: string; inspected: number }>()
  const [hovered, setHovered] = useState<SegmentId>()
  const [focused, setFocused] = useState<SegmentId>()
  const request = useRef(0)
  const initialRevision = useRef(revision)
  const lastSummary = useRef<StorageSummary>()
  const [readRevision, setReadRevision] = useState(revision)
  const [savedAt, setSavedAt] = useState<number>()

  const refresh = useCallback(async (currentRevision: number, force = false) => {
    const id = ++request.current
    setLoading(true)
    setFailed(false)
    setDiagnosisMessage('')
    setStorage(undefined)
    setProgress(undefined)
    try {
      if (!force) {
        const saved = await window.cleaner.readSavedStorage().catch(() => undefined)
        if (request.current !== id) return
        if (saved) {
          lastSummary.current = saved.data
          setStorage(saved.data)
          setSavedAt(saved.savedAt)
          return
        }
      }
      const usage = await window.cleaner.readStorageCapacity()
      if (request.current !== id) return
      setCapacity(usage)
      const summary = await window.cleaner.readStorage(force, ({ summary, location, inspected }) => {
        if (request.current !== id) return
        setStorage(summary)
        setProgress({ location, inspected })
      })
      if (request.current === id) {
        lastSummary.current = summary
        setStorage(summary)
        setSavedAt(undefined)
        setReadRevision(currentRevision)
      }
    } catch {
      if (request.current === id) {
        setStorage(lastSummary.current)
        setFailed(true)
      }
    } finally {
      if (request.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh(initialRevision.current)
    return () => { request.current++ }
  }, [refresh])

  async function diagnose() {
    const id = request.current
    setDiagnosing(true)
    setDiagnosisMessage('')
    try {
      const summary = await window.cleaner.readWindowsAllocation()
      if (request.current !== id) return
      if (summary) {
        lastSummary.current = summary
        setStorage(summary)
      }
      else setDiagnosisMessage('No se completó la consulta de administrador.')
    } catch (error) {
      if (request.current === id) {
        const message = error instanceof Error ? error.message.replace(/^.*?Error:\s*/, '') : ''
        setDiagnosisMessage(message || 'No se pudo obtener el informe de Windows.')
      }
    } finally {
      setDiagnosing(false)
    }
  }

  const usage = storage ?? capacity
  const complete = !!storage && !loading
  const segments: { id: SegmentId; bytes: number }[] = usage
    ? [
        ...(storage
          ? storage.categories.filter(({ bytes }) => bytes > 0)
            .map(({ id, bytes }) => ({ id: id === 'other' && !complete ? 'pending' as const : id, bytes }))
          : [{ id: 'pending' as const, bytes: usage.used }]),
        { id: 'free' as const, bytes: usage.free }
      ]
    : []
  const active = segments.find(({ id }) => id === (hovered ?? focused))
  const prefix = active ? segments.slice(0, segments.indexOf(active)).reduce((total, segment) => total + segment.bytes, 0) : 0
  const tooltipLeft = usage && active ? (prefix + active.bytes / 2) / usage.total * 100 : 0

  return (
    <section className="storage-card" aria-labelledby="storage-title" aria-busy={loading}>
      <div className="storage-heading">
        <div className="tool-icon disk-icon"><HardDrive size={22} /></div>
        <div>
          <h2 id="storage-title">Almacenamiento</h2>
          <span className="muted">Unidad de Windows {usage && `(${usage.drive})`}</span>
        </div>
        <button className="quiet-button" disabled={loading || diagnosing} onClick={() => void refresh(revision, true)}>
          <RefreshCw size={16} className={loading ? 'spin' : ''} /> Actualizar
        </button>
      </div>
      {usage && (
        <>
          <p className="storage-total"><strong>{formatBytes(usage.used)}</strong> usados de {formatBytes(usage.total)}</p>
          <div className="storage-bar" role="group" aria-label="Distribución del espacio">
            {segments.map(({ id, bytes }) => (
              <button key={id} type="button" className={`segment segment-${id}`}
                style={{ flexBasis: `${(bytes / usage.total) * 100}%` }}
                aria-label={`${labels[id]}, ${formatBytes(bytes)}`}
                aria-describedby={id === active?.id ? 'storage-tooltip' : undefined}
                onMouseEnter={() => setHovered(id)} onMouseLeave={() => setHovered(undefined)}
                onFocus={() => setFocused(id)} onBlur={() => setFocused(undefined)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setFocused(undefined)
                    setHovered(undefined)
                  }
                }} />
            ))}
            {active && (
              <div className="storage-tooltip" id="storage-tooltip" role="tooltip"
                style={{ left: `clamp(110px, ${tooltipLeft}%, calc(100% - 110px))` }}>
                <span><i className={`segment segment-${active.id}`} />{labels[active.id]}</span>
                <strong>{formatBytes(active.bytes)}</strong>
                <small>{(active.bytes / usage.total).toLocaleString('es-MX', { style: 'percent', maximumFractionDigits: 1 })} de la unidad</small>
              </div>
            )}
          </div>
          <ul className="storage-legend" aria-label="Categorías de almacenamiento">
            {segments.map(({ id, bytes }) => (
              <li key={id} onMouseEnter={() => setHovered(id)} onMouseLeave={() => setHovered(undefined)}>
                <span className={`segment segment-${id}`} />{labels[id]} <strong>{formatBytes(bytes)}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
      {storage && (
        <>
          {complete && <p className="storage-note">Las categorías son estimaciones del espacio en disco.{storage.partial && ' Parte del uso quedó sin identificar por límites del análisis o permisos de Windows.'}</p>}
          {complete && savedAt !== undefined && (
            <p className="storage-note">Lectura guardada del {formatReadingDate(savedAt)}. Pulsa Actualizar para volver a medir.</p>
          )}
          {complete && revision !== readRevision && (
            <p className="storage-note" role="status">El almacenamiento cambió desde la última lectura. Pulsa Actualizar para volver a medirlo.</p>
          )}
          {storage.windowsDetails.some(({ bytes }) => bytes > 0) && (
            <details className="storage-details">
              <summary>Desglose de Windows</summary>
              <ul className="storage-sources">
                {storage.windowsDetails.filter(({ bytes }) => bytes > 0).map(({ label, bytes }) => (
                  <li key={label}><span>{label}</span><strong>{formatBytes(bytes)}</strong></li>
                ))}
              </ul>
            </details>
          )}
          {complete && (storage.allocation || segments.some(({ id }) => id === 'other')) && (
            <div className="storage-diagnosis">
              <div>
                <strong>Diagnóstico del espacio restante</strong>
                <p>Windows solicitará permisos de administrador para consultar NTFS y las copias de sombra. La consulta es de solo lectura.</p>
              </div>
              <button className="quiet-button" disabled={diagnosing} onClick={() => void diagnose()}>
                {diagnosing ? 'Consultando Windows…' : 'Consultar con permisos'}
              </button>
              {diagnosisMessage && <p role="status">{diagnosisMessage}</p>}
              {storage.allocation && (
                <p role="status">
                  Metadatos NTFS: {storage.allocation.ntfsMetadata === null ? 'no disponible' : formatBytes(storage.allocation.ntfsMetadata)}.
                  {' '}Copias de sombra: {storage.allocation.shadowCopies === null ? 'no disponible' : formatBytes(storage.allocation.shadowCopies)}.
                  {' '}{storage.allocation.applied
                    ? 'Las cifras disponibles se incluyen en Windows.'
                    : 'Las cifras superan el espacio pendiente. La barra conserva el desglose anterior para evitar contar dos veces.'}
                </p>
              )}
            </div>
          )}
          {storage.sources.length > 0 && (
            <details className="storage-details">
              <summary>Carpetas con mayor uso en Windows y otros archivos</summary>
              <ul className="storage-sources">
                {storage.sources.map(({ location, bytes }) => (
                  <li key={location}><span title={location}>{location}</span><strong>{formatBytes(bytes)}</strong></li>
                ))}
              </ul>
            </details>
          )}
          {complete && storage.gaps.length > 0 && (
            <details className="storage-details">
              <summary>Ubicaciones que quedaron sin medir del todo</summary>
              <ul className="storage-sources">
                {storage.gaps.map(({ location, reason }) => (
                  <li key={location}><span title={location}>{location}</span><strong>{gapReasons[reason]}</strong></li>
                ))}
              </ul>
            </details>
          )}
          <details className="storage-details">
            <summary>Qué incluye cada categoría del sistema</summary>
            <dl>
              {categoryDetails.map(([label, description]) => (
                <div key={label}><dt>{label}</dt><dd>{description}</dd></div>
              ))}
            </dl>
          </details>
        </>
      )}
      {loading && <p role="status" className="muted storage-progress" title={progress?.location}>
        {progress ? `Revisando ${progress.location} · ${progress.inspected.toLocaleString('es-MX')} elementos` :
          usage ? 'Iniciando el desglose por categorías…' : 'Leyendo la capacidad de la unidad…'}
      </p>}
      {failed && <p role="status" className="muted">{usage ? 'No se pudo actualizar el desglose. Puedes volver a intentarlo.' : 'No se pudo leer el almacenamiento.'}</p>}
    </section>
  )
}
