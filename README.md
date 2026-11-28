# ClipStream Studio

Plataforma web para crear, reencuadrar, subtitular, traducir automáticamente y editar clips de streamers, basada en el núcleo **OpenShorts (MIT)** + **FFmpeg** + **Remotion** + **Gemini AI**.

## Importante: por qué NO funciona en GitHub Pages

Si activas **GitHub Pages** (`pages-build-deployment` / `actions/configure-pages`), **la página se quedará en blanco** porque:
1. GitHub Pages solo sirve archivos estáticos y no compila TypeScript/React desde la raíz (`/src/main.tsx`).
2. ClipStream Studio necesita un servidor activo con **Node.js 22**, **FFmpeg** y tu clave privada **`GEMINI_API_KEY`** para procesar videos, generar clips y exportar MP4.

## Cómo desplegar tu repositorio de GitHub correctamente

1. Sube este proyecto a tu repositorio de GitHub (`.gitignore` ya excluye `node_modules/`, `dist/`, `.env*` y `data/`).
2. Desactiva **GitHub Pages** en `Settings → Pages` si lo habías activado.
3. Conecta tu repositorio de GitHub a un hosting con soporte **Docker / Node.js**:
   - **Render (recomendado)**: Crea un **Web Service** (o **Blueprint** usando `render.yaml`), elige entorno **Docker**, añade la variable de entorno `GEMINI_API_KEY` y haz clic en **Deploy**.
   - **Railway / Fly.io / Google Cloud Run**: Conecta el repo de GitHub (detectará el `Dockerfile` automáticamente), añade `GEMINI_API_KEY` y despliega.
   - Si usas entorno Node nativo en lugar de Docker (asegúrate de tener `ffmpeg` instalado):
     - **Build**: `npm install && npm run build`
     - **Start**: `npm start`

## Desarrollo local

```bash
cp .env.example .env
# Añade tu GEMINI_API_KEY en .env
npm install
npm run dev
```

Abre `http://localhost:3000`.
