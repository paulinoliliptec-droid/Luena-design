// Arranque do servidor: liga o registo de erros (Observabilidade no portal).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { hookConsoleErrors } = await import("./lib/observe");
    hookConsoleErrors();
  }
}

export async function onRequestError(err: unknown, request: { path: string; method: string }) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logError } = await import("./lib/observe");
  logError("pedido", err, { path: request.path.split("?")[0].replace(/\/(acesso|c|encomenda)\/[^/]+/, "/$1/…"), method: request.method });
}
