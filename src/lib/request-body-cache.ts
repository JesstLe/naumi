// Per-Request read-only body inspection cache (pure Web Request/WeakMap APIs;
// safe to import from modules shared with client bundles such as generation-parameters.ts).
// Wrappers (canvas parameter check, billing identity, model routing) previously
// each called request.clone().formData() / request.clone().json(), duplicating
// multi-MB multipart uploads 3-4x in heap before the route handler ran.
// WeakMap entries are GC'd automatically with the Request; rejected parses are
// never pinned. The original Request stream stays untouched for the route handler.
const formCache = new WeakMap<Request, Promise<FormData>>();
const jsonCache = new WeakMap<Request, Promise<unknown>>();
const textCache = new WeakMap<Request, Promise<string>>();

export function cachedRequestFormData(request: Request): Promise<FormData> {
  let pending = formCache.get(request);
  if (!pending) {
    pending = request.clone().formData();
    formCache.set(request, pending);
    void pending.catch(() => {
      if (formCache.get(request) === pending) formCache.delete(request);
    });
  }
  return pending;
}

export function cachedRequestJson(request: Request): Promise<unknown> {
  let pending = jsonCache.get(request);
  if (!pending) {
    pending = request.clone().json();
    jsonCache.set(request, pending);
    void pending.catch(() => {
      if (jsonCache.get(request) === pending) jsonCache.delete(request);
    });
  }
  return pending;
}

export function cachedRequestText(request: Request): Promise<string> {
  let pending = textCache.get(request);
  if (!pending) {
    pending = request.clone().text();
    textCache.set(request, pending);
    void pending.catch(() => {
      if (textCache.get(request) === pending) textCache.delete(request);
    });
  }
  return pending;
}
