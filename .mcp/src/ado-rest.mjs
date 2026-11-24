const DEFAULT_API_VERSION = "7.1";

function trimSlashes(value) {
  return String(value || "").replace(/^\/+|\/+$/g, "");
}

function encodePathSegments(path) {
  return String(path || "")
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function normalizeOrgName(value) {
  return String(value || "")
    .replace(/^https:\/\/dev\.azure\.com\//i, "")
    .replace(/^https:\/\/[a-z0-9-]+\.visualstudio\.com\/?/i, "")
    .replace(/\/$/, "");
}

export class AdoRestClient {
  constructor({ organization, token, defaultProject = "" }) {
    if (!organization) throw new Error("AdoRestClient requires organization");
    if (!token) throw new Error("AdoRestClient requires token");

    this.organization = normalizeOrgName(organization);
    this.token = token;
    this.defaultProject = defaultProject;
    this.baseUrl = `https://dev.azure.com/${encodeURIComponent(this.organization)}`;
    this.vsrmBaseUrl = `https://vsrm.dev.azure.com/${encodeURIComponent(this.organization)}`;
    this.vsspsBaseUrl = `https://vssps.dev.azure.com/${encodeURIComponent(this.organization)}`;
    this.feedsBaseUrl = `https://feeds.dev.azure.com/${encodeURIComponent(this.organization)}`;
  }

  projectOrDefault(project) {
    const resolved = project || this.defaultProject;
    if (!resolved) throw new Error("project_required");
    return resolved;
  }

  buildUrl({ base = this.baseUrl, project = "", path = "", query = {}, apiVersion = DEFAULT_API_VERSION }) {
    const segments = [base.replace(/\/$/, "")];
    if (project) segments.push(encodeURIComponent(project));
    if (path) segments.push(encodePathSegments(trimSlashes(path)));

    const url = new URL(segments.join("/"));
    if (apiVersion) url.searchParams.set("api-version", apiVersion);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
    return url;
  }

  async request({ method = "GET", base, project = "", path, query, body, headers = {}, apiVersion = DEFAULT_API_VERSION, expected = [200], returnResponse = false }) {
    const url = this.buildUrl({ base, project, path, query, apiVersion });
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await response.text();
    let data;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!expected.includes(response.status)) {
      throw new Error(`ado_rest_failed:${response.status}:${method}:${url.pathname}:${JSON.stringify(data).slice(0, 1000)}`);
    }

    if (returnResponse) return { status: response.status, data };
    return data;
  }

  get(args) {
    return this.request({ ...args, method: "GET", expected: args.expected || [200] });
  }

  post(args) {
    return this.request({ ...args, method: "POST", expected: args.expected || [200, 201] });
  }

  put(args) {
    return this.request({ ...args, method: "PUT", expected: args.expected || [200, 201] });
  }

  patch(args) {
    return this.request({ ...args, method: "PATCH", expected: args.expected || [200, 201] });
  }
}
