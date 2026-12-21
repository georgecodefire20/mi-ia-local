# Mi IA Local

**Mi IA Local** es un asistente de inteligencia artificial privado que funciona completamente en tu computadora. Chatea contigo, escucha audios, analiza imágenes, lee PDF y Word, y muestra en vivo el código web que genera. Sin cuentas, sin suscripciones y sin enviar tus datos a terceros.

![Pantalla de inicio](docs/screenshots/inicio.png)

## Características

- 💬 **Chat en tiempo real**: las respuestas aparecen mientras se generan, con formato (listas, negritas, bloques de código).
- 🎤 **Mensajes de voz**: graba desde el micrófono o adjunta un audio; se transcribe y la IA responde.
- 🖼️ **Imágenes**: con un modelo de visión puedes enviar fotos para que las describa o analice.
- 📄 **Documentos PDF y Word (.docx)**: resúmenes y preguntas sobre su contenido.
- 🧑‍💻 **Vista previa de código**: si la IA escribe una página web (HTML/CSS/JS), se ejecuta en un panel lateral aislado, con pestaña de código y consola.
- 🗂️ **Historial**: las conversaciones se guardan localmente; puedes buscarlas, renombrarlas, fijarlas o borrarlas.
- 🔁 **Selector de modelos**: elige entre los modelos que tengas instalados.
- 🔒 **Privado por diseño**: el servidor solo acepta conexiones desde tu propia computadora (`127.0.0.1`).

## Capturas

**Conversación**

![Conversación](docs/screenshots/chat.png)

**Vista previa del código generado**

![Vista previa de código](docs/screenshots/vista-previa.png)

## Requisitos

- [Node.js](https://nodejs.org/) 20 o superior.
- [Ollama](https://ollama.com/) instalado y en ejecución.
- Al menos un modelo de lenguaje descargado en Ollama. El proyecto está pensado para modelos ligeros (por defecto LFM3), pero el selector muestra cualquier modelo que tengas instalado.
  - Para imágenes: un modelo con visión.
  - Para audio: un modelo con capacidad de transcripción.

> Los modelos de IA **no** se incluyen en este repositorio: se descargan aparte a través de Ollama y cada uno tiene su propia licencia.

## Instalación y uso

```bash
git clone https://github.com/georgecodefire20/mi-ia-local.git
cd mi-ia-local
npm install
npm start
```

Se abrirá el navegador en `http://127.0.0.1:8765`.

En Windows también puedes hacer doble clic en **`Iniciar Mi IA.bat`**: comprueba Node.js, instala las dependencias la primera vez y abre la aplicación.

## Configuración

Se puede ajustar con variables de entorno:

| Variable | Descripción | Valor por defecto |
|---|---|---|
| `PORT` | Puerto del servidor | `8765` |
| `OLLAMA_URL` | Dirección de Ollama | `http://127.0.0.1:11434` |
| `MI_IA_MODEL` | Modelo de texto preferido | `lfm3:1.7b-q4_K_M` |
| `MI_IA_AUDIO_MODEL` | Modelo para transcribir audio | `lfm3-audio:2b` |

## Cómo funciona

```
Navegador (public/)  ⇄  Servidor Node.js (server.js)  ⇄  Ollama (modelos locales)
                               │
                               └── data/  (chats, audios, imágenes y documentos)
```

- **`server.js`**: servidor HTTP sin frameworks. Gestiona las conversaciones, guarda los archivos, extrae el texto de PDF/Word y transmite las respuestas del modelo.
- **`public/`**: interfaz web (HTML, CSS y JavaScript sin dependencias).
- **`data/`**: se crea automáticamente al iniciar y guarda tus conversaciones. Está excluida del repositorio.

## Privacidad

Todo se procesa y se guarda en tu equipo. No hay telemetría ni llamadas a servicios externos: la única conexión es con Ollama en tu propia computadora.
