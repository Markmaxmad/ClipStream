# ClipStream Studio

Plataforma web para crear, reencuadrar, subtitular, traducir automáticamente y editar clips de streamers, basada en el núcleo **OpenShorts (MIT)** + **FFmpeg** + **Remotion** + **Gemini AI**.

## Requisitos
- Node.js 22+
- `ffmpeg` y `ffprobe` instalados en el sistema
- Variable de entorno `GEMINI_API_KEY`

## Cómo subirlo a GitHub y desplegarlo

1. **Sube este proyecto a tu repositorio de GitHub** (el archivo `.gitignore` ya excluye `node_modules/`, `dist/`, `.env*` y `data/`).
2. **Despliega conectando tu repo de GitHub** a cualquier plataforma compatible con Node.js o Docker (como **Render**, **Railway**, **Fly.io** o **Google Cloud Run**):
   - El proyecto incluye un `Dockerfile` listo con Node 22 y `ffmpeg`.
   - Configura la variable secreta `GEMINI_API_KEY` en el panel del hosting.
   - Si usas entorno Node nativo en lugar de Docker:
     - **Build**: `npm install && npm run build`
     - **Start**: `npm start`

> **Nota**: GitHub Pages solo sirve sitios estáticos y no ejecuta `server.ts` ni `ffmpeg`. Para tener la app funcionando desde tu repositorio de GitHub, conéctalo a uno de los servicios anteriores o ejecútalo con Docker.

## Desarrollo local

```bash
cp .env.example .env
# Añade tu GEMINI_API_KEY en .env
npm install
npm run dev
```

Abre `http://localhost:3000`.
