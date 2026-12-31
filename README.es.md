<div align="center">

# Nyx Media para OpenCode Rune

**Genera imágenes, vídeo, música y voz desde el chat de OpenCode con reAPI, CometAPI, BeatAPI o los proveedores que ya
conectaste en OpenCode, y aprueba cada generación con un clic antes de que se cobre nada.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/anak1n-twelf/rune-nyx-media?label=release)](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-JS%20contract%201.22-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Platform](https://img.shields.io/badge/platform-Windows-2ea44f)](#requisitos)

**[English](README.md)** · **Español**

[Recorrido](#recorrido) · [Proveedores y modelos](#proveedores-y-modelos) · [Instalación](#instalación) ·
[Instalar con un agente](#instalar-con-un-agente) · [Actualizar](#actualizar) · [Repositorio](#estructura-del-repositorio) ·
[Documentación](#documentación)

</div>

> **¿Vienes de la 0.15 o anterior?** Los proveedores propios de OpenAI (clave y Codex) y Google Gemini ya no están.
> Conéctalos en **Ajustes › Proveedores** de OpenCode y elígelos aquí en **OpenCode**. Los trabajos antiguos se siguen
> abriendo y tus claves guardadas no se tocan. La app muestra el plugin como **Nyx Studio**; su id sigue siendo
> `nyx-media`. Algunas capturas son de una versión anterior.

![Nyx Media: cuatro variantes de Midjourney en el chat y el panel de trabajos al lado](nyx-media/docs/images/hero.jpg)

Nyx Media da al agente de OpenCode Rune unas herramientas `nyx_media_*` para APIs de medios de pago. Pide un
póster, un clip o una canción con tus palabras; el agente elige el modelo y las opciones, y el plugin hace el
resto: retiene la petición hasta que la apruebas, la envía, sigue el trabajo en segundo plano, guarda los
archivos en la carpeta que elijas y muestra el resultado en el chat y en su propio panel lateral.

- **No se gasta nada sin ti.** Cada generación espera en una tarjeta de aprobación con **Generate** y **Cancel**.
- **Las claves nunca pasan por el chat.** Se pegan una vez en Ajustes y se guardan en el llavero del sistema.
- **Los trabajos sobreviven al chat.** El plugin vigila cada trabajo por su cuenta, guarda los archivos y te avisa,
  aunque el turno del agente ya haya terminado.
- **Un panel con todo lo que has generado**, de todas las sesiones, en cinco vistas.
- **O créalo tú.** Un destello en el composer de OpenCode lo convierte en una barra de creación, con el precio antes de enviar.

## Recorrido

### Aprueba antes de que se cobre nada

![La tarjeta de aprobación en el panel de Nyx Media](nyx-media/docs/images/approval.png)

Cuando el agente pide una generación, todavía no se envía nada. El plugin valida la petición (modelo, prompt,
opciones y que haya una clave guardada), la guarda como borrador y trae el panel **Nyx Media** al frente con una
tarjeta de aprobación: el modelo, el prompt, las opciones elegidas y el aviso de que no se cobra nada hasta pulsar
**Generate**. Un aviso en la app y una notificación de Windows te dicen que está esperando.

**Generate** envía la única petición; la tarjeta pasa a un esqueleto animado y después al resultado. **Cancel** la
descarta y no se cobra nada:

![Un borrador cancelado](nyx-media/docs/images/cancelled.png)

La aprobación viene activada. Puedes quitarla en **Ajustes › Nyx Media › Generation**; entonces el agente tiene
que pasar `confirmSpend: true` de forma explícita, y una llamada sin él se rechaza antes de que salga ninguna
petición de tu equipo.

### El resultado en el chat

![Variantes de Midjourney en el chat](nyx-media/docs/images/chat-gallery.jpg)

La aprobación, el progreso y los archivos terminados salen bajo la respuesta que los pidió, y también lo que creas en el
composer. Los vídeos se reproducen ahí mismo, y fotos y vídeos se abren a pantalla completa. El agente recibe un mensaje
cuando termina su generación y sigue solo. En **Ajustes › General** hay seis diseños y se puede desactivar todo esto.

### Un panel para cada generación

![El panel en vista de tarjetas](nyx-media/docs/images/panel-cards.jpg)

El panel lateral **Nyx Media** guarda cada trabajo: las imágenes (hasta una galería 2×2 por trabajo), el modelo,
el prompt, el proveedor, el tiempo y lo que costó, en dólares y en créditos. Los trabajos en curso muestran un
esqueleto animado. Al pasar el ratón por una tarjeta puedes abrir el archivo en su carpeta, copiar el id del
trabajo, mover los archivos a la Papelera de reciclaje o quitar la tarjeta.

Cambia entre **This session** y **All sessions**, y filtra por **Images**, **Video** o **Music**. Cinco vistas
(tarjetas, cuadrícula, lista, mosaico y escaparate) que se recuerdan entre reinicios:

| Cuadrícula | Lista |
| --- | --- |
| ![Vista de cuadrícula](nyx-media/docs/images/panel-grid.jpg) | ![Vista de lista](nyx-media/docs/images/panel-list.jpg) |

La cuadrícula y la lista cargan una imagen por trabajo filtrado. Las tarjetas cargan hasta cuatro.
Si Rune no puede leer la imagen directamente, el panel puede mostrar una versión reducida incluso al
ampliarla. Abre el archivo guardado para verlo a resolución completa.

### Estilos y continuaciones de Midjourney

Guarda tus códigos `--sref` con una imagen de cada uno, usa cualquier imagen como estilo, y varía, amplía, aleja, desplaza,
repite o anima una de las cuatro imágenes. Cada continuación es un borrador con su precio por delante.

### Música con Suno

![Una canción de Suno en el panel](nyx-media/docs/images/music.png)

Canciones y efectos de sonido con Suno a través de reAPI. Una canción trae sus pistas con forma de onda y botones
para reproducir y abrir la carpeta; admite letras propias, estilos, modo instrumental, género de la voz y loops de
sonido con tonalidad y tempo.

### Ajustes › Nyx Media

![Ajustes › Nyx Media](nyx-media/docs/images/settings.png)

- **Dónde se guardan las generaciones**: la carpeta donde se descarga cada trabajo terminado, con **Open folder**.
- **Generation**: el interruptor **Approve each generation**.
- **Proveedores**: pega la clave una vez (va al llavero del sistema y el campo se vacía),
  compruébala con **Check** mediante una petición gratuita de solo lectura, bórrala con **Delete** y consulta el
  saldo de la cuenta cuando el proveedor lo ofrece.

### Descargas que llegan

Algunas redes bloquean por nombre el servidor de archivos de reAPI. Nyx Media incluye **nyx-fetch**, un pequeño
descargador en Rust que usa Encrypted Client Hello, así que el nombre no viaja a la vista; los certificados siempre
se verifican. Es opcional y solo hace falta en redes que bloquean ese servidor. Ver
[nyx-fetch](nyx-media/README.md#ech-downloader-nyx-fetch-030).

## Proveedores y modelos

| Proveedor | Para qué lo usa Nyx Media |
| --- | --- |
| [reAPI](https://reapi.ai) | Imágenes, vídeo y música (Suno). Saldo visible en Ajustes. |
| [CometAPI](https://www.cometapi.com) | Imágenes y vídeo. Saldo visible en Ajustes con un token de uso. |
| [BeatAPI](https://beatapi.io) | Imágenes y vídeo. Saldo visible en Ajustes. |
| OpenCode | Imágenes y vídeo con los proveedores que conectaste en OpenCode (Gemini, OpenAI, OpenRouter…). Sin clave aquí. |
| ElevenLabs, Grok y Fish Audio | Voz: un texto leído palabra por palabra. Sirven las claves guardadas en el plugin Bots. |
| El tuyo | Imágenes de cualquier servidor que funcione como el de OpenAI: un servicio, una pasarela o un programa de tu equipo. |

Los modelos principales por proveedor y tipo; el resto está en la [guía del plugin](nyx-media/README.md#image-models-on-reapi):

| Proveedor | Tipo | Modelos | Destacado |
| --- | --- | --- | --- |
| reAPI | Imagen | `midjourney` | Versiones 8.2, 8.1, 7, 6.1, 6, 5.2, 5.1 · Niji · relax / fast / turbo · relación de aspecto, stylize, chaos, weird, seed, prompt negativo, raw, HD, draft, tile, imágenes de referencia · 4 variantes por trabajo |
| reAPI | Imagen | `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst` y el resto de la familia GPT Image | Tamaño, calidad, complejidad, fondo, formato de salida, imágenes de referencia y máscaras |
| reAPI | Imagen | `nano-banana-2.1` | Relación de aspecto, resolución 1K / 2K / 4K, nivel de razonamiento, búsqueda, imágenes de referencia |
| reAPI | Imagen | `nano-banana-3` (o `gemini-nano-banana-3`), `nano-banana-3-official` | Generar, reescalar o separar en capas SVG · 15 relaciones de aspecto · de 1K a 8K · fondo transparente · hasta 14 imágenes y 10 vídeos de referencia · máscara · búsqueda · nivel de razonamiento |
| reAPI | Vídeo | `doubao-seedance-2.5-face` | Tamaño, 480p–1080p, 4–30 s, audio, formato de salida, imágenes de referencia |
| reAPI | Vídeo | `veo3.1-fast`, `veo3.1-fast-official`, `veo3.1-quality-official` | Relación de aspecto, resolución hasta 4K, audio en las variantes oficiales |
| reAPI | Vídeo | `kling-3-0` | Relación de aspecto, 3–15 s, standard / pro / 4K, sonido |
| reAPI | Música | `suno-music` | Canciones: V6, V6 Mini, V6 Wild · letras propias, estilo, título, instrumental, género de la voz |
| reAPI | Música | `suno-sounds` | Efectos de sonido y loops: tonalidad, tempo, loop |
| CometAPI | Imagen | `seedream-*` (por ejemplo `seedream-5-0-pro-260628`) | Tamaño, formato de salida, marca de agua |
| CometAPI | Imagen | `flux-*` | Solo prompt |
| CometAPI | Imagen | `gemini-nano-banana-3` | Construcción de la petición: relación de aspecto, resolución, imágenes de referencia, fondo, formato de salida |
| CometAPI | Vídeo | `seedance-2-5` | Duración y tamaño |
| CometAPI | Vídeo | `veo3.1`, `veo3.1-fast` | Duración y tamaño |
| CometAPI | Vídeo | `minimax-h3`, `minimax-h3-max` | Duración y tamaño |
| CometAPI | Vídeo | `kling-*` | Relación de aspecto, duración, standard / pro, sonido |
| reAPI | Imagen | `midjourney-v9` | HD, thinking, `--sref`, y después ampliar, variar, repetir y describir |
| reAPI | Imagen | Seedream 5.5 y 5.0 Pro, FLUX 3.1, FLUX Kontext, Qwen Image 3.0, Grok Imagine 2.0, Muse Image 2 y más | Cada uno con sus opciones documentadas |
| BeatAPI | Imagen | `mj-v9`, `muse-image-2` | Midjourney V9 con tus estilos |
| BeatAPI | Vídeo | `muse-video-2`, `seedance-2.6-flash`, `happywan`, `kling-v4.5-preview` | Precio por delante; Kling a 480p es un borrador |
| OpenCode | Imagen y vídeo | Los modelos activos de tus proveedores conectados | Solo las opciones que declara cada modelo |
| Voz | Voz | `eleven_v4`, `grok-tts`, `s3-pro` y otros | Lista de voces con muestras, precio según la longitud |

**Esta lista irá creciendo.** Añadimos modelos y proveedores a medida que salen; sigue las
[releases](https://github.com/anak1n-twelf/rune-nyx-media/releases) o abre un issue para pedir uno.

Las opciones se comprueban contra cada modelo antes de enviar nada: una opción que el modelo no admite, o un valor
fuera de su rango, se rechaza con la lista de valores válidos, así que una errata nunca cuesta créditos. Los
modelos que responden en la misma petición (los de imagen de OpenCode, las voces, y la familia GPT Image y Nano Banana 3 de
CometAPI) se guardan en cuanto responden.

## Instalación

```sh
opencode plugin add github:anak1n-twelf/rune-nyx-media#main
```

Con `#main`, OpenCode Desktop comprueba si hay actualizaciones al arrancar y cada 24 horas, instala una versión
nueva y recarga el plugin. Para quitarlo: `opencode plugin remove github:anak1n-twelf/rune-nyx-media#main`.

Antes de instalar, borra cualquier copia manual del plugin: la carpeta del zip
`%APPDATA%\rune-opencode\plugins\nyx-media` o un clon manual. Si están las dos, OpenCode carga la copia local sin dar ningún error, y el
paquete y sus actualizaciones no se usan hasta que quites esa copia.

### Requisitos

- **Windows 10 u 11.** Las descargas usan `curl.exe` (incluido en Windows) y el borrado usa la Papelera de reciclaje.
- **OpenCode Rune** con plugins JavaScript (contrato 1.22 o posterior).
- Una clave de API de al menos un proveedor.

### Después de instalar

1. En Rune, abre **Settings › Extensions › Plugins** y acepta el aviso **Enable plugin**, que solo sale una vez
   (o activa Nyx Media).
2. Abre **Settings › Nyx Media**, elige dónde se guardan las generaciones y pega tus claves.
3. Opcional, solo si tu red bloquea el servidor de archivos de reAPI: instala nyx-fetch (abajo).

`opencode plugin add` no instala **nyx-fetch**, el descargador opcional con Encrypted Client Hello. Todo lo demás
funciona sin él: los archivos se guardan con `curl.exe`, y un proxy de descargas configurado en Settings › Nyx
Media también cubre redes filtradas. Solo si tu red bloquea por nombre el servidor de archivos de reAPI y no
quieres usar un proxy, copia `nyx-fetch.exe` de la [última release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest)
en `%LOCALAPPDATA%\Programs\nyx-media\` o constrúyelo una vez con `tools\install.ps1` desde el paquete, el zip o un
clon del repositorio. El plugin lo busca en `%LOCALAPPDATA%\Programs\nyx-media\` cuando tu carpeta de Descargas
está en `C:\Users\<tú>\`, y si no busca `nyx-fetch.exe` en el `PATH`. Vive fuera de la carpeta del plugin, así que
las actualizaciones lo conservan.

### Instalación manual (zip)

El zip de la última release es la alternativa manual. Descarga `nyx-media-*.zip` de la
[última release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest) y extrae la carpeta `nyx-media`
en `%APPDATA%\rune-opencode\plugins\nyx-media`. En Rune, abre **Settings › Extensions › Plugins**, pulsa
**Reload** y acepta el aviso **Enable plugin**, que solo sale una vez. Abre **Settings › Nyx Media**, elige dónde
se guardan las generaciones y pega tus claves. El paso opcional de nyx-fetch es el mismo de arriba.

Después pide algo al agente, por ejemplo: *"Genera con Midjourney en reAPI un póster en acuarela de un zorro
astronauta, 16:9."*

La guía completa, con cada herramienta y cada opción, está en [`nyx-media/README.md`](nyx-media/README.md)
(inglés) y en resumen en [`nyx-media/README.es.md`](nyx-media/README.es.md).

## Instalar con un agente

Copia este prompt en OpenCode (o en cualquier agente con acceso a la terminal) en el equipo con Windows. GitHub
añade un botón para copiar el bloque. El prompt está en inglés porque así lo entiende cualquier agente.

```text
Install the Nyx Media plugin for OpenCode Rune on this Windows machine.

1. If %APPDATA%\rune-opencode\plugins\nyx-media exists, stop and tell me before installing anything: it is a manual
   copy that must be removed first, or a development checkout if it is a junction. Do not delete it yourself.
2. Run: opencode plugin add github:anak1n-twelf/rune-nyx-media#main
   If opencode is not on PATH, use the opencode CLI shipped with OpenCode Rune.
3. Do not edit %USERPROFILE%\.config\opencode\opencode.jsonc by hand, and do not touch other plugins or anything
   else in %USERPROFILE%\.config\opencode.
4. Do not install nyx-fetch and never ask me for an API key.
5. Report the installed version and tell me to reload: Settings > Extensions > Plugins > Nyx Media > Enable
   (accept the one-time prompt) or Reload, then paste my keys in Settings > Nyx Media.

If anything fails, stop and show me the error. Do not delete anything.
```

El agente necesita PowerShell y acceso a la red, sin permisos de administrador. Tus claves siguen en el llavero y
tu historial de trabajos en el almacén de Rune, así que no se tocan.

## Actualizar

Con `#main` en el comando de instalación, OpenCode Desktop comprueba si hay actualizaciones al arrancar y cada
24 horas, instala una versión nueva y recarga el plugin; si la nueva no carga, sigue la anterior. Sin `#main`,
ejecuta `opencode plugin update`. Las claves están en el llavero del sistema y la lista de trabajos en el almacén
de plugins de Rune, fuera de la carpeta del plugin, así que ambas se conservan al actualizar. Si instalaste el zip
o una copia manual, bórrala antes de pasarte al paquete, o actualízala sustituyendo la carpeta `nyx-media` y
pulsando **Settings › Extensions › Plugins › Nyx Media › Reload**.

## Estructura del repositorio

| Ruta | Qué es |
| --- | --- |
| `nyx-media/` | El plugin: `plugin.toml`, `init.js`, módulos, idiomas, tests, capturas, README (EN/ES), PRIVACY, CHANGELOG |
| `nyx-media/init.js` | Herramientas, borradores de aprobación, conexión con Ajustes y el panel, descargas y saldo |
| `nyx-media/lib/providers.js` | Constructores de peticiones y comprobación de opciones para cada proveedor y modelo |
| `nyx-media/lib/generate.js` | Crear un trabajo y leer su estado, con la protección de gasto |
| `nyx-media/lib/watch.js` | Vigilancia en segundo plano: borradores, aprobación, consultas, reintentos y guardado |
| `nyx-media/lib/download.js` | Descargas a la carpeta de generaciones con `curl.exe` o `nyx-fetch` |
| `nyx-media/lib/panel.js` | El panel lateral: tarjetas, cuadrícula, lista, filtros y la tarjeta de aprobación |
| `nyx-media/lib/previews.js` | Vistas previas por lotes en Windows |
| `nyx-media/lib/settings.js` | Ajustes › Nyx Media |
| `nyx-media/tools/nyx-fetch/` | El descargador ECH opcional en Rust y su instalador |
| `nyx-media/test/` | Tests de Node para cada módulo (`node test/<nombre>.test.js`) |

## Documentación

- [Guía y referencia del plugin](nyx-media/README.md) (inglés) · [Guía en español](nyx-media/README.es.md)
- [Privacidad](nyx-media/PRIVACY.md): qué se guarda, dónde y qué se envía a cada proveedor
- [Cambios](nyx-media/CHANGELOG.md)
- [Seguridad](SECURITY.md) · [Cómo contribuir](CONTRIBUTING.md) · [Código de conducta](CODE_OF_CONDUCT.md)

## Desarrollo

Sin paso de compilación ni npm install. Ejecuta los tests con Node 18 o posterior:

```powershell
Get-ChildItem nyx-media\test\*.test.js | ForEach-Object { node $_.FullName }
```

Para probar un cambio en Rune, crea un junction de la carpeta `nyx-media` en `%APPDATA%\rune-opencode\plugins\` y
pulsa **Reload** en Settings › Extensions › Plugins.

## Licencia

[MIT](LICENSE). Nyx Media es un plugin independiente, sin relación con reAPI, CometAPI, BeatAPI, OpenAI, Google, ElevenLabs, xAI, Fish Audio, Midjourney, Suno
ni el proyecto OpenCode. Lo que generes se rige por los términos y precios de cada proveedor.
