# Guía del proyecto

- Mantén TypeScript estricto y usa nombres descriptivos en español para la UI y en inglés para símbolos técnicos.
- Conserva el límite entre `main`, `preload` y `renderer`: React no debe importar módulos Node ni Electron.
- Expón por preload acciones puntuales con `contextBridge`; no expongas `ipcRenderer`, `fs`, `shell` ni APIs generales.
- Valida datos IPC en el proceso principal. Para acciones de archivo, usa IDs de resultados conocidos y vuelve a comprobar alcance, tipo y estado del archivo antes de modificarlo.
- Organiza la lógica por capacidad (temporales, archivos grandes, aplicaciones) y mantén componentes de UI enfocados en presentación y estado visible.
- Prefiere composición, funciones pequeñas y tipos explícitos antes que clases o abstracciones genéricas sin necesidad.
- La limpieza automática solo puede abarcar ubicaciones permitidas y debe excluir enlaces, rutas fuera del alcance, archivos recientes y elementos en uso.
- Los archivos personales encontrados en una búsqueda informativa no se consideran basura ni se eliminan automáticamente.
- Diseña para accesibilidad: etiquetas para controles, estados vacíos, errores claros, foco visible y confirmación de acciones destructivas.
- Usa tipografía y recursos locales; no envíes nombres de archivos ni rutas fuera del equipo.
