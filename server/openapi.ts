export function buildOpenApiSpec(baseUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "ClipStream Studio API (OpenShorts Engine)",
      version: "1.0.0",
      description:
        "REST API escalable para ingesta de videos de streamers, detección de momentos con IA, seguimiento facial, reencuadre vertical, edición por EDL, subtítulos animados y traducción automática.",
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        BearerAuth: { type: "http", scheme: "bearer" },
        ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
      },
    },
    security: [{ BearerAuth: [] }, { ApiKeyAuth: [] }],
    paths: {
      "/health": {
        get: { summary: "Estado de salud del servicio", responses: { "200": { description: "OK" } } },
      },
      "/api/v1/jobs": {
        get: { summary: "Listar proyectos y clips generados", responses: { "200": { description: "Lista de proyectos" } } },
        post: {
          summary: "Crear un nuevo trabajo de generación de clips desde URL pública",
          responses: { "202": { description: "Trabajo encolado" } },
        },
      },
      "/api/v1/jobs/{jobId}": {
        get: { summary: "Obtener estado, progreso y clips de un proyecto", responses: { "200": { description: "Detalle del proyecto" } } },
        delete: { summary: "Eliminar proyecto y liberar almacenamiento", responses: { "200": { description: "Eliminado" } } },
      },
      "/api/v1/clips/{jobId}/{clipIndex}/translate": {
        post: { summary: "Traducir automáticamente los subtítulos de un clip", responses: { "200": { description: "Subtítulos traducidos" } } },
      },
      "/api/v1/clips/{jobId}/{clipIndex}/export": {
        post: { summary: "Renderizar y exportar MP4 final con subtítulos, hook y efectos", responses: { "200": { description: "Clip exportado" } } },
      },
    },
  };
}
