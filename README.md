<p align="center">
  <img src="src/renderer/src/assets/w-cleaner.png" width="108" alt="Logo de W Cleaner" />
</p>

<h1 align="center">W Cleaner</h1>

<p align="center"><strong>Entiende qué ocupa espacio en tu PC y decide qué liberar.</strong></p>
<p align="center">Aplicación de escritorio para Windows 11 · Electron · React · TypeScript</p>
<p align="center">
  <a href="#capturas">Capturas</a> ·
  <a href="#qué-puedes-hacer">Funciones</a> ·
  <a href="#ejecutar-en-windows">Ejecutar en Windows</a>
</p>

## Capturas

![Resumen de W Cleaner con una barra de almacenamiento por categorías y una leyenda con el tamaño de cada una](docs/screenshots/resumen.jpg)

| Archivos grandes | Papelera |
| --- | --- |
| [![Lista de archivos grandes ordenada por tamaño, con un archivo seleccionado](docs/screenshots/archivos-grandes.jpg)](docs/screenshots/archivos-grandes.jpg) | [![Papelera con el nombre, ubicación original, fecha de eliminación y tamaño de cada elemento](docs/screenshots/papelera.jpg)](docs/screenshots/papelera.jpg) |

*Capturas de W Cleaner con datos de ejemplo.*

## Qué puedes hacer

| Sección | Qué muestra y qué puedes hacer |
| --- | --- |
| **Resumen** | Consulta el espacio ocupado y disponible en la unidad de Windows. La barra muestra las categorías conforme avanza la lectura. Al pasar el ratón sobre un segmento puedes ver su tamaño y porcentaje. |
| **Archivos temporales** | Revisa archivos de `%TEMP%` de tu usuario que llevan al menos 24 horas sin modificarse. Selecciona qué eliminar y confirma la operación. |
| **Archivos grandes** | Busca archivos de al menos 250 MB en Escritorio, Descargas, Documentos y Videos. Puedes enviar los seleccionados a la Papelera de Windows. |
| **Papelera** | Consulta los nombres, las ubicaciones originales y las fechas de eliminación disponibles. Puedes vaciarla después de confirmar la eliminación definitiva. |

W Cleaner guarda las últimas lecturas en el equipo y muestra su fecha al volver a abrir la app. Usa **Actualizar** para consultar el disco de nuevo. Las acciones de limpieza requieren una lectura actual y el proceso principal vuelve a validar los archivos antes de modificarlos.

El desglose de almacenamiento es estimado. Si parte del espacio queda sin identificar, puedes consultar las ubicaciones que quedaron sin medir del todo. El diagnóstico opcional de NTFS y copias de sombra es de solo lectura y requiere permisos de administrador.

## Ejecutar en Windows

Necesitas **Windows 11**, **Git** y **Node.js 22 o posterior** con npm.

```powershell
git clone https://github.com/vargased94/w-cleaner.git
cd w-cleaner
npm ci
npm run dev
```

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Abre la aplicación en modo de desarrollo. |
| `npm run typecheck` | Comprueba los tipos de TypeScript. |
| `npm run build` | Compila la app en `out/`. |
| `npm run preview` | Abre la versión compilada. |

Este repositorio contiene el código fuente. El comando de compilación genera la app para previsualizarla desde el proyecto.

## Estructura del proyecto

| Carpeta | Responsabilidad |
| --- | --- |
| [`src/main`](src/main) | Lectura del sistema de archivos, diagnóstico de almacenamiento y validación de las operaciones de limpieza. |
| [`src/preload`](src/preload) | API limitada que conecta la interfaz con el proceso principal de Electron. |
| [`src/renderer`](src/renderer) | Interfaz en React y recursos del logo. |
| [`src/shared`](src/shared) | Tipos y contratos de comunicación entre procesos. |
