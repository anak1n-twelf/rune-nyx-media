# Nyx Media para OpenCode Rune

Genera imágenes, vídeo y música desde el chat de OpenCode con reAPI, CometAPI, Google Gemini y OpenAI, y aprueba cada generación
con un clic antes de que se cobre nada.

[English](README.md) · [Repositorio (README completo en español)](../README.es.md) · [Privacidad](PRIVACY.md) · [Cambios](CHANGELOG.md)

![Nyx Media: cuatro variantes de Midjourney en el chat y el panel de trabajos al lado](docs/images/hero.jpg)

Nyx Media da al agente de OpenCode Rune unas herramientas `nyx_media_*` para APIs de medios de pago. Pides un
póster, un clip o una canción con tus palabras; el agente elige el modelo y las opciones, y el plugin hace el
resto: retiene la petición hasta que la apruebas, la envía, sigue el trabajo en segundo plano, guarda los
archivos en la carpeta que elijas y muestra el resultado en el chat y en su panel lateral.

- **No se gasta nada sin ti.** Cada generación espera en una tarjeta con **Generate** y **Cancel**.
- **Las claves nunca pasan por el chat.** Se pegan una vez en Ajustes y se guardan en el llavero del sistema.
- **Los trabajos sobreviven al chat.** El plugin vigila cada trabajo, guarda los archivos y te avisa, aunque el
  turno del agente ya haya terminado.
- **Un panel con todo lo que has generado**, de todas las sesiones, en vista de tarjetas, cuadrícula o lista.

## Recorrido

### Aprueba antes de pagar

![La tarjeta de aprobación en el panel de Nyx Media](docs/images/approval.png)

Cuando el agente pide una generación todavía no se envía nada. El plugin valida la petición (modelo, prompt,
opciones y que haya clave), la guarda como borrador y trae el panel **Nyx Media** al frente con una tarjeta de
aprobación: modelo, prompt, opciones y el aviso de que no se cobra nada hasta pulsar **Generate**. Un aviso en la
app y una notificación de Windows te dicen que está esperando.

**Generate** envía la única petición; la tarjeta pasa a un esqueleto animado y luego al resultado. **Cancel** la
descarta sin coste:

![Un borrador cancelado](docs/images/cancelled.png)

La aprobación viene activada. Puedes quitarla en **Ajustes › Nyx Media › Generation**; entonces el agente debe
pasar `confirmSpend: true` explícitamente, y sin él la llamada se rechaza antes de que salga nada de tu equipo.

### El resultado en el chat

![Variantes de Midjourney en el chat](docs/images/chat-gallery.jpg)

Al terminar, el agente lee los archivos guardados y Rune los muestra en la conversación. Midjourney trae sus
cuatro variantes; imágenes, vídeos y música quedan en tu carpeta de generaciones.

### Un panel para todo

![El panel en vista de tarjetas](docs/images/panel-cards.jpg)

El panel lateral **Nyx Media** guarda cada trabajo: las imágenes (hasta una galería 2×2), el modelo, el prompt, el
proveedor, el tiempo y lo que costó en dólares y créditos. Al pasar el ratón puedes abrir la carpeta, copiar el id,
mover los archivos a la Papelera o quitar la tarjeta. Filtra por **This session** / **All sessions** y por
**Images**, **Video** o **Music**:

| Cuadrícula | Lista |
| --- | --- |
| ![Cuadrícula](docs/images/panel-grid.jpg) | ![Lista](docs/images/panel-list.jpg) |

La cuadrícula y la lista cargan la primera imagen de cada trabajo. Las tarjetas cargan hasta cuatro.
Si Rune no puede leer un archivo directamente, el panel puede reducir la vista previa de PNG y JPEG
a 640 píxeles en el lado mayor. Al ampliarla verás esa misma versión. Abre el archivo desde su carpeta
para verlo a resolución completa. Rune gestiona por separado la galería del chat.

### Galería: reutilizar, repetir y reintentar sin sorpresas

Una imagen terminada cuya URL pública HTTPS conserva el proveedor puede **seleccionarse** en el panel. La barra
de selección ofrece **Use as reference** (inserta las URL en el composer si el host lo permite, o las copia al
portapapeles; máximo 16 referencias, porque ningún modelo acepta más en una generación) y **Edit**: un diálogo
con prompt, proveedor, modelo y preset de forma que crea un **borrador de aprobación** con esas imágenes como
referencia. Nada se envía ni se cobra hasta pulsar **Generate** en la tarjeta, igual que con cualquier otra
generación. Una imagen guardada solo en disco, sin URL pública, explica por qué no puede seleccionarse.

El botón **Details** abre un detalle con la vista ampliada, el prompt completo, el modelo, las fechas y las
acciones habituales; **Repeat** solo está activo mientras el trabajo conserva su solicitud original. En la
cabecera puedes **buscar** por prompt, modelo, proveedor o id, marcar **favoritos** (persistentes) y filtrar
por estado.

Tres acciones distintas y honestas para trabajos que no salieron bien: **Retry generation** crea un *nuevo*
borrador de aprobación desde una copia saneada de la solicitud (nunca envía nada por sí solo),
**Check again** hace una única consulta gratuita de estado, y **Stop watching** solo deja de vigilar el trabajo
en este plugin: no existe un endpoint de cancelación verificado en ningún proveedor, así que tampoco se afirma
que el proveedor haya cancelado nada. **Cancel** queda para el borrador aún no enviado.

Los **presets de forma** (fondo de pantalla 16:9, móvil 9:16, publicación 1:1 y personalizado) se traducen a
las opciones que cada modelo acepta de verdad y se validan antes de crear el borrador; la tarjeta de aprobación
muestra el preset aplicado y mantiene el coste estimado como desconocido cuando nadie lo conoce. Comandos,
la píldora del composer (oculta cuando **Show the Nyx Media pill above the composer** está desactivado en
Ajustes) y el menú «+» del composer (**Imagen** y **Vídeo**) abren el panel ya filtrado; su única entrada en
Nueva pestaña (con el icono de foto y la descripción) también lo abre. Nada de esto escribe texto por ti ni
genera nada. Una barra de estado del composer muestra **Nyx: N en marcha** solo mientras hay algún
trabajo en curso (solo icono en barras compactas) y abre el panel; se puede ocultar con **Show the Nyx Media
running indicator in the composer toolbar** en Ajustes.

En el composer, `@img:` (contrato 1.22) ofrece imágenes y vídeos terminados con URL pública HTTPS, leídos de
forma síncrona de la lista en memoria del vigilante (como máximo 32): inserta la URL como texto y adjunta el
modelo del trabajo como nota. **Use as reference** en el panel sigue igual.

Solo se aceptan referencias en **HTTPS públicas**: el generador y la galería rechazan `localhost`, direcciones
privadas o reservadas, nombres de red interna y URL con credenciales incrustadas, no solo los esquemas no HTTPS.

### Música con Suno

![Una canción de Suno en el panel](docs/images/music.png)

Canciones y efectos de sonido con Suno a través de reAPI: letras propias, estilo, título, instrumental, voz, y
loops con tonalidad y tempo.

### Ajustes › Nyx Media

![Ajustes › Nyx Media](docs/images/settings.png)

- **Dónde se guardan las generaciones**, con **Open folder**.
- **Generation**: los interruptores **Approve each generation**, **Show the Nyx Media pill above the composer**
  (`showComposerPill`, activado por defecto; al desactivarlo la píldora de Nyx Media sobre el composer se oculta
  al momento, sin reiniciar, mientras los comandos, el menú «+» y el panel siguen disponibles) y **Show the Nyx
  Media running indicator in the composer toolbar** (`showComposerToolbar`, activado por defecto; al desactivarlo
  la barra **Nyx: N en marcha** del composer se oculta al momento, sin reiniciar, y sigue apareciendo solo con
  trabajos en curso cuando está activada).
- **Una sección por proveedor**: pega la clave una vez (va al llavero y el campo se vacía), **Check** con una
  petición gratuita de solo lectura, **Delete** (pide confirmación antes de borrarla), y el saldo cuando el
  proveedor lo da.

### Descargas que llegan

Algunas redes bloquean por nombre el servidor de archivos de reAPI. Nyx Media incluye **nyx-fetch**, un pequeño
descargador en Rust con Encrypted Client Hello: el nombre no viaja a la vista y los certificados siempre se
verifican. Es opcional.

## Proveedores y modelos

| Proveedor | Tipo | Modelos |
| --- | --- | --- |
| reAPI | Imagen | `midjourney` (8.2 a 5.1, Niji, relax/fast/turbo, 4 variantes), familia GPT Image (`gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`…), `nano-banana-2.1`, `nano-banana-3`, `nano-banana-3-official` |
| reAPI | Vídeo | `doubao-seedance-2.5-face`, `seedance-2-6`, `seedance-2-6-flash`, `muse-video-2`, `veo3.1-fast`, `veo3.1-fast-official`, `veo3.1-quality-official`, `kling-4-5-preview`, `kling-3-0` |
| reAPI | Música | `suno-music` (V6, V6 Mini, V6 Wild), `suno-sounds` |
| CometAPI | Imagen | `seedream-*`, `flux-*`, `gemini-nano-banana-3` (solo construcción de la petición) |
| CometAPI | Vídeo | `seedance-2-5`, `seedance-2.6` (próximamente; alias `seedance-2-6`), `veo3.1`, `veo3.1-fast`, `minimax-h3`, `minimax-h3-max`, `kling-4.5`, `kling-*` |
| OpenAI | Imagen | `gpt-image-2` y posteriores con clave de API o con tu Codex CLI (suscripción de ChatGPT) |
| Google | Imagen y vídeo | `gemini-*-image*`; `gemini-omni-1.2-flash`, `veo-*` |

**La lista irá creciendo**: añadimos modelos y proveedores a medida que salen. Sigue las
[releases](https://github.com/anak1n-twelf/rune-nyx-media/releases) o abre un issue para pedir uno. La tabla
completa con las opciones de cada modelo está en el [README del repositorio](../README.md#providers-and-models).

Las opciones se comprueban antes de enviar: una opción que el modelo no admite o un valor fuera de rango se
rechaza con la lista de valores válidos, así que una errata nunca cuesta créditos.

## Instalación

```sh
opencode plugin add github:anak1n-twelf/rune-nyx-media#main
```

Con `#main`, OpenCode Desktop comprueba si hay actualizaciones al arrancar y cada 24 horas, instala una versión
nueva y recarga el plugin. Para quitarlo: `opencode plugin remove github:anak1n-twelf/rune-nyx-media#main`.

Antes de instalar, borra cualquier copia manual: la carpeta del zip `%APPDATA%\rune-opencode\plugins\nyx-media` o
un clon manual. Si están las dos, OpenCode carga la copia local sin dar ningún error, y el
paquete y sus actualizaciones no se usan hasta que quites esa copia.

Requisitos: **Windows 10 u 11**, **OpenCode Rune** con plugins JavaScript (contrato 1.22 o posterior) y una clave
de al menos un proveedor.

1. En Rune, **Settings › Extensions › Plugins**, activa Nyx Media y acepta el aviso **Enable plugin** (sale una
   vez), o pulsa **Reload**.
2. En **Settings › Nyx Media**, elige la carpeta de generaciones y pega tus claves.
3. Opcional, solo si tu red bloquea el servidor de archivos de reAPI: instala el descargador ECH (ver más abajo).
   `opencode plugin add` no instala `nyx-fetch.exe`; sin él las descargas usan `curl.exe`, y un proxy de descargas
   en Settings › Nyx Media también cubre redes filtradas.

### Instalación manual (zip)

Descarga `nyx-media-*.zip` de la [última release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest) y
extrae la carpeta `nyx-media` en `%APPDATA%\rune-opencode\plugins\nyx-media`. En Rune, **Settings › Extensions ›
Plugins**, pulsa **Reload** y acepta **Enable plugin**. En **Settings › Nyx Media**, elige la carpeta de
generaciones y pega tus claves. El descargador ECH opcional funciona igual que arriba.

Para nyx-fetch, copia el `nyx-fetch.exe` de la [última release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest)
en `%LOCALAPPDATA%\Programs\nyx-media\` o ejecuta `tools\install.ps1` desde el zip, un clon o la carpeta
`nyx-media\tools` del paquete.

Después pide algo al agente, por ejemplo: *"Genera con Midjourney en reAPI un póster en acuarela de un zorro
astronauta, 16:9."*

Con `#main`, OpenCode Desktop actualiza solo al arrancar y cada 24 horas, instala la versión nueva y recarga el
plugin; si la nueva no carga, sigue la anterior. Sin `#main`, ejecuta `opencode plugin update`. Las claves (en el
llavero) y la lista de trabajos (en el almacén de Rune) no están en la carpeta, así que se conservan. Si instalaste
el zip o una copia manual, bórrala antes de pasarte al paquete, o actualízala sustituyendo la carpeta `nyx-media` y
pulsando **Reload**.

La referencia completa de herramientas y opciones está en inglés en [README.md](README.md).

## Licencia

[MIT](LICENSE). Nyx Media es un plugin independiente, sin relación con reAPI, CometAPI, OpenAI, Midjourney, Suno
ni el proyecto OpenCode. Lo que generes se rige por los términos y precios de cada proveedor.
