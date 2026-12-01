import { randomBytes } from "crypto";
import jwt from "jsonwebtoken";

const API_BASE = "https://api.github.com";
const OWNER = "Society-E-X-E";
const REPOSITORY = "web-society-exe";
const CATALOG_PATH = "src/app/services-data.json";
const MAX_SERVICES_PER_CATEGORY = 20;
const IMAGE_PATH = /^\/catalog\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:png|jpe?g|webp|svg)$/i;

export class CatalogIntegrationError extends Error {
  constructor(message, code = "UPSTREAM", details = {}) {
    super(message);
    this.name = "CatalogIntegrationError";
    this.code = code;
    this.details = details;
  }
}

export function validateCatalog(value, availableImages) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "fullStack,primary") {
    return "El catálogo debe contener únicamente las categorías primary y fullStack.";
  }
  for (const category of ["primary", "fullStack"]) {
    const services = value[category];
    if (!Array.isArray(services) || services.length < 1 || services.length > MAX_SERVICES_PER_CATEGORY) {
      return `La categoría ${category} debe tener entre 1 y ${MAX_SERVICES_PER_CATEGORY} servicios.`;
    }
    for (const service of services) {
      if (!service || typeof service !== "object" || Array.isArray(service) ||
          Object.keys(service).sort().join(",") !== "description,image,title" ||
          typeof service.title !== "string" || !service.title.trim() || service.title.length > 160 ||
          typeof service.description !== "string" || !service.description.trim() || service.description.length > 2000 ||
          typeof service.image !== "string" || !IMAGE_PATH.test(service.image) ||
          !availableImages.has(`public${service.image}`)) {
        return `Hay un servicio inválido en la categoría ${category}; revisa título, descripción e imagen existente.`;
      }
    }
  }
  return null;
}

function getConfig() {
  const appId = process.env.GITHUB_CATALOG_APP_ID;
  const installationId = process.env.GITHUB_CATALOG_INSTALLATION_ID;
  const privateKey = process.env.GITHUB_CATALOG_PRIVATE_KEY;
  if (!/^\d+$/.test(appId || "") || !/^\d+$/.test(installationId || "") || !privateKey) {
    throw new CatalogIntegrationError("La integración del catálogo no está configurada.", "CONFIGURATION");
  }
  return { appId, installationId, privateKey: privateKey.replace(/\\n/g, "\n") };
}

async function githubRequest(path, token, options = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    throw new CatalogIntegrationError("No se pudo conectar con GitHub.", "UPSTREAM", { cause: error.name });
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new CatalogIntegrationError("GitHub devolvió una respuesta no válida.", "UPSTREAM");
  }
  if (!response.ok) {
    const code = response.status === 409 || response.status === 422 ? "CONFLICT" : "UPSTREAM";
    throw new CatalogIntegrationError("GitHub no pudo completar la operación del catálogo.", code, { status: response.status });
  }
  return result;
}

async function getInstallationToken() {
  const { appId, installationId, privateKey } = getConfig();
  let appJwt;
  try {
    const now = Math.floor(Date.now() / 1000);
    appJwt = jwt.sign({ iat: now - 30, exp: now + 8 * 60, iss: appId }, privateKey, { algorithm: "RS256" });
  } catch (error) {
    throw new CatalogIntegrationError("La clave de GitHub App no es válida.", "CONFIGURATION", { cause: error.name });
  }
  const response = await fetch(`${API_BASE}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${appJwt}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(10000),
  }).catch((error) => {
    throw new CatalogIntegrationError("No se pudo obtener acceso temporal a GitHub.", "UPSTREAM", { cause: error.name });
  });
  if (!response.ok) {
    throw new CatalogIntegrationError("GitHub rechazó el acceso de la aplicación al repositorio.", "CONFIGURATION", { status: response.status });
  }
  const result = await response.json().catch(() => null);
  if (!result || typeof result.token !== "string" || !result.token) {
    throw new CatalogIntegrationError("GitHub no devolvió un token de instalación válido.", "UPSTREAM");
  }
  return result.token;
}

async function readSnapshot(token) {
  const reference = await githubRequest(`/repos/${OWNER}/${REPOSITORY}/git/ref/heads/main`, token);
  const baseSha = reference.object?.sha;
  if (!/^[0-9a-f]{40}$/i.test(baseSha || "")) {
    throw new CatalogIntegrationError("GitHub devolvió una referencia main no válida.");
  }
  const [file, tree] = await Promise.all([
    githubRequest(`/repos/${OWNER}/${REPOSITORY}/contents/${CATALOG_PATH}?ref=${baseSha}`, token),
    githubRequest(`/repos/${OWNER}/${REPOSITORY}/git/trees/${baseSha}?recursive=1`, token),
  ]);
  if (file.type !== "file" || typeof file.sha !== "string" || typeof file.content !== "string" ||
      file.encoding !== "base64" || tree.truncated || !Array.isArray(tree.tree)) {
    throw new CatalogIntegrationError("No se pudo leer de forma segura el catálogo de main.");
  }
  let catalog;
  try {
    catalog = JSON.parse(Buffer.from(file.content.replace(/\s/g, ""), "base64").toString("utf8"));
  } catch {
    throw new CatalogIntegrationError("El catálogo actual en main no contiene JSON válido.");
  }
  const availableImages = new Set(tree.tree.filter((item) =>
    item.type === "blob" && item.path.startsWith("public/catalog/")
  ).map((item) => item.path));
  const validationError = validateCatalog(catalog, availableImages);
  if (validationError) throw new CatalogIntegrationError("El catálogo actual en main no es válido.", "UPSTREAM");
  return { catalog, baseSha, fileSha: file.sha, availableImages };
}

export async function getCatalogSnapshot() {
  const token = await getInstallationToken();
  const { catalog, baseSha, fileSha, availableImages } = await readSnapshot(token);
  return {
    catalog,
    baseSha,
    fileSha,
    images: [...availableImages].filter((path) => /\.(?:png|jpe?g|webp|svg)$/i.test(path)).sort(),
  };
}

export async function createCatalogPullRequest({ catalog, expectedBaseSha, expectedFileSha, recheckAccess }) {
  if (!/^[0-9a-f]{40}$/i.test(expectedBaseSha || "") || !/^[0-9a-f]{40}$/i.test(expectedFileSha || "")) {
    throw new CatalogIntegrationError("Actualiza el catálogo antes de guardar.", "CONFLICT");
  }
  const token = await getInstallationToken();
  const snapshot = await readSnapshot(token);
  const validationError = validateCatalog(catalog, snapshot.availableImages);
  if (validationError) throw new CatalogIntegrationError(validationError, "INVALID");
  if (snapshot.baseSha !== expectedBaseSha || snapshot.fileSha !== expectedFileSha) {
    throw new CatalogIntegrationError("El catálogo cambió desde que lo abriste. Recarga antes de guardar.", "STALE");
  }
  await recheckAccess();

  const branch = `dashboard-catalog-${Date.now()}-${randomBytes(4).toString("hex")}`;
  let branchCreated = false;
  try {
    await githubRequest(`/repos/${OWNER}/${REPOSITORY}/git/refs`, token, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: snapshot.baseSha }),
    });
    branchCreated = true;
    await githubRequest(`/repos/${OWNER}/${REPOSITORY}/contents/${CATALOG_PATH}`, token, {
      method: "PUT",
      body: JSON.stringify({
        message: "Update website services catalog from dashboard",
        content: Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`, "utf8").toString("base64"),
        sha: snapshot.fileSha,
        branch,
      }),
    });
    const pullRequest = await githubRequest(`/repos/${OWNER}/${REPOSITORY}/pulls`, token, {
      method: "POST",
      body: JSON.stringify({
        title: "Actualizar catálogo de servicios",
        body: "Cambio propuesto desde el dashboard. Revisar el catálogo y las comprobaciones antes de fusionar.",
        head: `${OWNER}:${branch}`,
        base: "main",
      }),
    });
    return { number: pullRequest.number, url: pullRequest.html_url, branch };
  } catch (error) {
    if (branchCreated && error instanceof CatalogIntegrationError) {
      error.details.branch = branch;
    }
    throw error;
  }
}
